package bridge

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
)

func testLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func signBody(secret, body []byte) string {
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write(body)
	return signaturePrefix + hex.EncodeToString(mac.Sum(nil))
}

func webhookRequest(body []byte, signature string) *http.Request {
	req := httptest.NewRequest(http.MethodPost, "/webhook", bytes.NewReader(body))
	if signature != "" {
		req.Header.Set("X-Supernote-Signature", signature)
	}
	return req
}

func TestWebhookSignatureVerification(t *testing.T) {
	secret := []byte("correct-secret")
	body := []byte(`{"eventType":"note.processing_completed","payload":{"file_path":"Note/DAILY.note"}}`)
	tampered := []byte(`{"eventType":"note.processing_completed","payload":{"file_path":"Note/OTHER.note"}}`)
	nonNote := []byte(`{"eventType":"file.created"}`)
	validSignature := signBody(secret, body)
	wrongPrefix := "sha1=" + strings.TrimPrefix(validSignature, signaturePrefix)

	tests := []struct {
		name         string
		body         []byte
		signature    string
		bridgeSecret []byte
		wantStatus   int
		wantKick     bool
	}{
		{"valid note event", body, validSignature, secret, http.StatusOK, true},
		{"valid non-note event", nonNote, signBody(secret, nonNote), secret, http.StatusOK, false},
		{"wrong secret", body, signBody([]byte("wrong-secret"), body), secret, http.StatusUnauthorized, false},
		{"tampered body", tampered, validSignature, secret, http.StatusUnauthorized, false},
		{"missing signature header", body, "", secret, http.StatusUnauthorized, false},
		{"wrong signature prefix", body, wrongPrefix, secret, http.StatusUnauthorized, false},
		{"malformed signature hex", body, "sha256=not-hex", secret, http.StatusUnauthorized, false},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			b := New(Options{WebhookSecret: tt.bridgeSecret, Logger: testLogger()})
			rec := httptest.NewRecorder()
			b.Handler().ServeHTTP(rec, webhookRequest(tt.body, tt.signature))

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d", rec.Code, tt.wantStatus)
			}
			if got := len(b.kick) > 0; got != tt.wantKick {
				t.Fatalf("kick queued = %t, want %t", got, tt.wantKick)
			}
		})
	}
}

func TestWebhookBodyLimit(t *testing.T) {
	secret := []byte("secret")
	b := New(Options{WebhookSecret: secret, Logger: testLogger()})
	handler := b.Handler()

	exact := webhookBodyOfSize(maxWebhookBody)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, webhookRequest(exact, signBody(secret, exact)))
	if rec.Code != http.StatusOK {
		t.Fatalf("body of exactly %d bytes: status = %d, want %d", maxWebhookBody, rec.Code, http.StatusOK)
	}
	if len(b.kick) != 1 {
		t.Fatalf("body of exactly %d bytes: kick queued = %d, want 1", maxWebhookBody, len(b.kick))
	}
	<-b.kick

	tooLarge := webhookBodyOfSize(maxWebhookBody + 1)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, webhookRequest(tooLarge, signBody(secret, tooLarge)))
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("body of %d bytes: status = %d, want %d", len(tooLarge), rec.Code, http.StatusRequestEntityTooLarge)
	}
	if len(b.kick) != 0 {
		t.Fatalf("oversized body queued %d kicks, want 0", len(b.kick))
	}
}

func webhookBodyOfSize(size int) []byte {
	prefix := []byte(`{"eventType":"note.test","padding":"`)
	suffix := []byte(`"}`)
	if size < len(prefix)+len(suffix) {
		panic("requested webhook body is too small")
	}
	body := make([]byte, 0, size)
	body = append(body, prefix...)
	body = append(body, bytes.Repeat([]byte("a"), size-len(prefix)-len(suffix))...)
	body = append(body, suffix...)
	return body
}

func TestWebhookKicksCoalesce(t *testing.T) {
	secret := []byte("secret")
	body := []byte(`{"eventType":"note.processing_completed"}`)
	signature := signBody(secret, body)
	b := New(Options{WebhookSecret: secret, Logger: testLogger()})
	handler := b.Handler()

	for range 5 {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, webhookRequest(body, signature))
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
		}
	}
	if len(b.kick) != 1 {
		t.Fatalf("kick channel length = %d, want 1 (kicks must coalesce)", len(b.kick))
	}
}

func TestHealthz(t *testing.T) {
	b := New(Options{Logger: testLogger()})
	rec := httptest.NewRecorder()
	b.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
}

func TestProcessOnlyHandlesNotebooksUnderWatchedFolders(t *testing.T) {
	var buf bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	b := New(Options{
		WatchPrefixes: []string{"/NOTE"},
		ExcludePaths:  []string{"/NOTE/Note/Archive"},
		Logger:        logger,
	})

	tests := []struct {
		name     string
		filePath string
		want     bool
	}{
		{name: "top-level notebook", filePath: "NOTE/Note/DAILY.note", want: true},
		{name: "nested notebook", filePath: "NOTE/Note/Projects/WORK.note", want: true},
		{name: "old outbox copy", filePath: "NOTE/Note/Supernote Bridge.note"},
		{name: "excluded folder", filePath: "NOTE/Note/Archive/OLD.note"},
		{name: "similar folder name", filePath: "NOTES/Note/DAILY.note"},
		{name: "not a notebook", filePath: "NOTE/Note/DAILY.pdf"},
	}
	for i, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			buf.Reset()
			event := opc.Event{
				Seq:       fmt.Sprint(i),
				EventType: "note.processing_completed",
				Payload:   json.RawMessage(fmt.Sprintf(`{"file_path":%q}`, tt.filePath)),
			}
			if err := b.Process(context.Background(), event); err != nil {
				t.Fatalf("Process: %v", err)
			}
			out := buf.String()
			if tt.want {
				if !strings.Contains(out, "processing notebook event") {
					t.Fatalf("watched event was not processed:\n%s", out)
				}
				if !strings.Contains(out, tt.filePath) {
					t.Fatalf("processed event log does not include the file path:\n%s", out)
				}
				return
			}
			if !strings.Contains(out, "skipping event for notebook outside watched folders") {
				t.Fatalf("unwatched notebook was not skipped:\n%s", out)
			}
			if strings.Contains(out, "processing notebook event") {
				t.Fatalf("unwatched notebook was also processed:\n%s", out)
			}
		})
	}
}

type fakeStore struct {
	cursor string
	sets   []string
}

func (s *fakeStore) Cursor(context.Context) (string, error) {
	return s.cursor, nil
}

func (s *fakeStore) SetCursor(_ context.Context, cursor string) error {
	s.cursor = cursor
	s.sets = append(s.sets, cursor)
	return nil
}

type listCall struct {
	Token         string
	EventTypes    []string
	ExcludeActors []string
	Limit         int
}

type fakeSource struct {
	calls []listCall
	fn    func(listCall) (opc.EventsPage, error)
}

func (s *fakeSource) ListEvents(_ context.Context, token string, eventTypes, excludeActors []string, limit int) (opc.EventsPage, error) {
	call := listCall{
		Token:         token,
		EventTypes:    append([]string(nil), eventTypes...),
		ExcludeActors: append([]string(nil), excludeActors...),
		Limit:         limit,
	}
	s.calls = append(s.calls, call)
	return s.fn(call)
}

func TestCatchUpPagesInOrderAndPersistsAfterEachPage(t *testing.T) {
	pages := []opc.EventsPage{
		{Events: []opc.Event{{Seq: "1"}, {Seq: "2"}}, NextSyncToken: "t1", HasMore: true},
		{Events: []opc.Event{{Seq: "3"}}, NextSyncToken: "t2", HasMore: false},
	}
	next := 0
	source := &fakeSource{fn: func(listCall) (opc.EventsPage, error) {
		if next >= len(pages) {
			return opc.EventsPage{}, fmt.Errorf("unexpected extra ListEvents call")
		}
		page := pages[next]
		next++
		return page, nil
	}}
	store := &fakeStore{cursor: "start"}
	b := New(Options{Source: source, Store: store, Logger: testLogger()})

	var processed []string
	b.process = func(_ context.Context, event opc.Event) error {
		processed = append(processed, event.Seq)
		return nil
	}
	err := b.catchUp(context.Background())
	if err != nil {
		t.Fatalf("catchUp: %v", err)
	}

	if !slices.Equal(processed, []string{"1", "2", "3"}) {
		t.Fatalf("processed = %v, want [1 2 3]", processed)
	}
	if len(source.calls) != 2 {
		t.Fatalf("ListEvents calls = %d, want 2", len(source.calls))
	}
	for i, wantToken := range []string{"start", "t1"} {
		call := source.calls[i]
		if call.Token != wantToken {
			t.Errorf("call %d token = %q, want %q", i, call.Token, wantToken)
		}
		if !slices.Equal(call.EventTypes, []string{"note.*"}) {
			t.Errorf("call %d event types = %v, want [note.*]", i, call.EventTypes)
		}
		if !slices.Equal(call.ExcludeActors, []string{"self"}) {
			t.Errorf("call %d excluded actors = %v, want [self]", i, call.ExcludeActors)
		}
		if call.Limit != 200 {
			t.Errorf("call %d limit = %d, want 200", i, call.Limit)
		}
	}
	if !slices.Equal(store.sets, []string{"t1", "t2"}) {
		t.Fatalf("cursor writes = %v, want [t1 t2]", store.sets)
	}
	if store.cursor != "t2" {
		t.Fatalf("cursor = %q, want t2", store.cursor)
	}
}

func TestCatchUpDoesNotPersistCursorWhenProcessingFails(t *testing.T) {
	tests := []struct {
		name       string
		failSeq    string
		wantCursor string
		wantSets   []string
	}{
		{name: "first page", failSeq: "2", wantCursor: "start"},
		{name: "second page", failSeq: "3", wantCursor: "t1", wantSets: []string{"t1"}},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			pages := []opc.EventsPage{
				{Events: []opc.Event{{Seq: "1"}, {Seq: "2"}}, NextSyncToken: "t1", HasMore: true},
				{Events: []opc.Event{{Seq: "3"}}, NextSyncToken: "t2", HasMore: false},
			}
			next := 0
			source := &fakeSource{fn: func(listCall) (opc.EventsPage, error) {
				page := pages[next]
				next++
				return page, nil
			}}
			store := &fakeStore{cursor: "start"}
			b := New(Options{Source: source, Store: store, Logger: testLogger()})
			b.process = func(_ context.Context, event opc.Event) error {
				if event.Seq == tt.failSeq {
					return errors.New("processing failed")
				}
				return nil
			}

			err := b.catchUp(context.Background())
			if err == nil {
				t.Fatal("catchUp succeeded, want processing error")
			}
			if store.cursor != tt.wantCursor {
				t.Fatalf("cursor = %q, want %q", store.cursor, tt.wantCursor)
			}
			if !slices.Equal(store.sets, tt.wantSets) {
				t.Fatalf("cursor writes = %v, want %v", store.sets, tt.wantSets)
			}
		})
	}
}

func TestCatchUpFirstRunFastForwardsWithoutProcessing(t *testing.T) {
	pages := []opc.EventsPage{
		{Events: []opc.Event{{Seq: "old-1"}}, NextSyncToken: "t1", HasMore: true},
		{Events: []opc.Event{{Seq: "old-2"}}, NextSyncToken: "t2", HasMore: false},
	}
	next := 0
	source := &fakeSource{fn: func(listCall) (opc.EventsPage, error) {
		page := pages[next]
		next++
		return page, nil
	}}
	store := &fakeStore{}
	b := New(Options{Source: source, Store: store, Logger: testLogger()})

	processed := 0
	b.process = func(context.Context, opc.Event) error {
		processed++
		return nil
	}
	err := b.catchUp(context.Background())
	if err != nil {
		t.Fatalf("catchUp: %v", err)
	}

	if processed != 0 {
		t.Fatalf("processed %d events on first run, want 0", processed)
	}
	if len(source.calls) != 2 {
		t.Fatalf("ListEvents calls = %d, want 2", len(source.calls))
	}
	if source.calls[0].Token != "" || source.calls[1].Token != "t1" {
		t.Fatalf("fast-forward tokens = %q, %q; want empty, t1", source.calls[0].Token, source.calls[1].Token)
	}
	if !slices.Equal(store.sets, []string{"t2"}) {
		t.Fatalf("cursor writes = %v, want [t2]", store.sets)
	}
	if store.cursor != "t2" {
		t.Fatalf("cursor = %q, want t2", store.cursor)
	}
}

func TestCatchUpFinishesPageBeforeStopping(t *testing.T) {
	pages := []opc.EventsPage{
		{Events: []opc.Event{{Seq: "1"}, {Seq: "2"}}, NextSyncToken: "t1", HasMore: true},
		{Events: []opc.Event{{Seq: "3"}}, NextSyncToken: "t2", HasMore: false},
	}
	next := 0
	source := &fakeSource{fn: func(listCall) (opc.EventsPage, error) {
		page := pages[next]
		next++
		return page, nil
	}}
	store := &fakeStore{cursor: "start"}
	b := New(Options{Source: source, Store: store, Logger: testLogger()})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var processed []string
	b.process = func(_ context.Context, event opc.Event) error {
		processed = append(processed, event.Seq)
		if event.Seq == "2" {
			cancel()
		}
		return nil
	}

	if err := b.catchUp(ctx); err != nil {
		t.Fatalf("catchUp: %v", err)
	}
	if !slices.Equal(processed, []string{"1", "2"}) {
		t.Fatalf("processed = %v, want the in-flight page [1 2]", processed)
	}
	if len(source.calls) != 1 {
		t.Fatalf("ListEvents calls = %d, want 1 (no new page after shutdown)", len(source.calls))
	}
	if store.cursor != "t1" {
		t.Fatalf("cursor = %q, want t1", store.cursor)
	}
}

type handlerCall struct {
	fileID   string
	filePath string
}

type fakeHandler struct {
	calls []handlerCall
	err   error
}

func (h *fakeHandler) HandleFile(_ context.Context, fileID, filePath string) error {
	h.calls = append(h.calls, handlerCall{fileID: fileID, filePath: filePath})
	return h.err
}

func TestProcessCallsFileHandlerForCompletedAllowlistedNotebook(t *testing.T) {
	payload := func(fileID, filePath string) json.RawMessage {
		fields := map[string]string{"file_id": fileID, "file_path": filePath}
		data, err := json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}

	tests := []struct {
		name          string
		eventType     string
		payload       json.RawMessage
		watchPrefixes []string
		excludePaths  []string
		wantCalls     int
	}{
		{
			name:          "completed watched notebook",
			eventType:     "note.processing_completed",
			payload:       payload("file-1", "/NOTE/DAILY.note"),
			watchPrefixes: []string{"/NOTE"},
			wantCalls:     1,
		},
		{
			name:          "camel case file id",
			eventType:     "note.processing_completed",
			payload:       json.RawMessage(`{"fileId":"file-2","filePath":"/NOTE/DAILY.note"}`),
			watchPrefixes: []string{"NOTE"},
			wantCalls:     1,
		},
		{
			name:          "excluded notebook",
			eventType:     "note.processing_completed",
			payload:       payload("file-3", "NOTE/Archive/OLD.note"),
			watchPrefixes: []string{"/NOTE"},
			excludePaths:  []string{"NOTE/Archive"},
		},
		{
			name:          "other event type",
			eventType:     "note.transcription_completed",
			payload:       payload("file-4", "/NOTE/DAILY.note"),
			watchPrefixes: []string{"/NOTE"},
		},
		{
			name:          "notebook outside watched folders",
			eventType:     "note.processing_completed",
			payload:       payload("file-5", "/DOCUMENT/OTHER.note"),
			watchPrefixes: []string{"/NOTE"},
		},
		{
			name:          "missing file id",
			eventType:     "note.processing_completed",
			payload:       json.RawMessage(`{"file_path":"/NOTE/DAILY.note"}`),
			watchPrefixes: []string{"/NOTE"},
		},
		{
			name:          "missing file path",
			eventType:     "note.processing_completed",
			payload:       json.RawMessage(`{"file_id":"file-6"}`),
			watchPrefixes: []string{"/NOTE"},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			handler := &fakeHandler{}
			b := New(Options{
				WatchPrefixes: tt.watchPrefixes,
				ExcludePaths:  tt.excludePaths,
				Handler:       handler,
				Logger:        testLogger(),
			})
			event := opc.Event{Seq: "1", EventType: tt.eventType, Payload: tt.payload}
			if err := b.Process(context.Background(), event); err != nil {
				t.Fatalf("Process: %v", err)
			}
			if len(handler.calls) != tt.wantCalls {
				t.Fatalf("handler calls = %v, want %d", handler.calls, tt.wantCalls)
			}
			if tt.wantCalls == 1 {
				want := handlerCall{fileID: "file-1", filePath: "/NOTE/DAILY.note"}
				if json.Valid(tt.payload) && strings.Contains(string(tt.payload), "file-2") {
					want = handlerCall{fileID: "file-2", filePath: "/NOTE/DAILY.note"}
				}
				if handler.calls[0] != want {
					t.Fatalf("handler call = %+v, want %+v", handler.calls[0], want)
				}
			}
		})
	}
}

func TestProcessReturnsFileHandlerError(t *testing.T) {
	handler := &fakeHandler{err: errors.New("pipeline exploded")}
	b := New(Options{
		WatchPrefixes: []string{"/NOTE"},
		Handler:       handler,
		Logger:        testLogger(),
	})
	event := opc.Event{
		Seq:       "7",
		EventType: "note.processing_completed",
		Payload:   json.RawMessage(`{"file_id":"file-7","file_path":"/NOTE/DAILY.note"}`),
	}
	err := b.Process(context.Background(), event)
	if err == nil || !strings.Contains(err.Error(), "pipeline exploded") {
		t.Fatalf("Process error = %v, want the handler error", err)
	}
}

func TestCatchUpHandlerErrorLeavesCursorUnchanged(t *testing.T) {
	source := &fakeSource{fn: func(listCall) (opc.EventsPage, error) {
		return opc.EventsPage{
			Events: []opc.Event{{
				Seq:       "8",
				EventType: "note.processing_completed",
				Payload:   json.RawMessage(`{"file_id":"file-8","file_path":"/NOTE/DAILY.note"}`),
			}},
			NextSyncToken: "t1",
		}, nil
	}}
	store := &fakeStore{cursor: "start"}
	handler := &fakeHandler{err: errors.New("handler failed")}
	b := New(Options{
		Source:        source,
		Store:         store,
		WatchPrefixes: []string{"/NOTE"},
		Handler:       handler,
		Logger:        testLogger(),
	})

	if err := b.catchUp(context.Background()); err == nil {
		t.Fatal("catchUp succeeded, want the handler error")
	}
	if store.cursor != "start" {
		t.Fatalf("cursor = %q, want start", store.cursor)
	}
	if len(store.sets) != 0 {
		t.Fatalf("cursor writes = %v, want none", store.sets)
	}
	if len(handler.calls) != 1 || handler.calls[0] != (handlerCall{fileID: "file-8", filePath: "/NOTE/DAILY.note"}) {
		t.Fatalf("handler calls = %+v, want one with file-8", handler.calls)
	}
}

func TestRunRunsJobsAtStartupAndOnInjectedClock(t *testing.T) {
	var listCalls atomic.Int32
	source := &fakeSource{fn: func(listCall) (opc.EventsPage, error) {
		listCalls.Add(1)
		return opc.EventsPage{NextSyncToken: "t1"}, nil
	}}
	store := &fakeStore{cursor: "start"}

	var clock atomic.Int64
	start := time.Date(2026, time.December, 5, 9, 0, 0, 0, time.UTC)
	clock.Store(start.UnixNano())

	type timerRequest struct {
		wait time.Duration
		ch   chan time.Time
	}
	requests := make(chan timerRequest, 8)

	started := make(chan int, 8)
	var runs atomic.Int32
	b := New(Options{
		Source: source,
		Store:  store,
		Logger: testLogger(),
		Jobs: []Job{{
			Name:     "test-job",
			Interval: time.Minute,
			Run: func(context.Context) error {
				n := int(runs.Add(1))
				if n == 1 && listCalls.Load() == 0 {
					t.Error("startup job ran before the first catch-up")
				}
				started <- n
				return nil
			},
		}},
	})
	b.now = func() time.Time { return time.Unix(0, clock.Load()) }
	b.newTimer = func(wait time.Duration) (<-chan time.Time, func()) {
		ch := make(chan time.Time, 1)
		requests <- timerRequest{wait: wait, ch: ch}
		return ch, func() {}
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		b.Run(ctx)
	}()
	defer func() {
		cancel()
		<-done
	}()

	waitForValue(t, started, "startup job run")
	if listCalls.Load() != 1 {
		t.Fatalf("ListEvents calls at startup job = %d, want 1", listCalls.Load())
	}

	request := waitForValue(t, requests, "job timer request")
	if request.wait != time.Minute {
		t.Fatalf("first job wait = %v, want 1m", request.wait)
	}
	clock.Store(start.Add(2 * time.Minute).UnixNano())
	request.ch <- start.Add(2 * time.Minute)
	waitForValue(t, started, "scheduled job run")
	if listCalls.Load() != 1 {
		t.Fatalf("job run triggered a catch-up: ListEvents calls = %d", listCalls.Load())
	}
}

func TestRunRunsJobsInWorkerWithoutOverlappingCatchUp(t *testing.T) {
	var listCalls atomic.Int32
	secondCatchUp := make(chan struct{})
	releaseSecond := make(chan struct{})
	source := &fakeSource{fn: func(listCall) (opc.EventsPage, error) {
		switch listCalls.Add(1) {
		case 2:
			close(secondCatchUp)
			<-releaseSecond
		}
		return opc.EventsPage{NextSyncToken: "t2"}, nil
	}}
	store := &fakeStore{cursor: "start"}

	jobStarted := make(chan struct{})
	releaseJob := make(chan struct{})
	b := New(Options{
		Source: source,
		Store:  store,
		Logger: testLogger(),
		Jobs: []Job{{
			Name:     "blocking-job",
			Interval: time.Hour,
			Run: func(context.Context) error {
				close(jobStarted)
				<-releaseJob
				return nil
			},
		}},
	})

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		b.Run(ctx)
	}()
	defer func() {
		cancel()
		<-done
	}()

	waitForSignal(t, jobStarted, "startup job")
	b.kickWorker()

	select {
	case <-secondCatchUp:
		t.Fatal("catch-up ran while the startup job was still running")
	case <-time.After(50 * time.Millisecond):
	}
	if listCalls.Load() != 1 {
		t.Fatalf("ListEvents calls during job = %d, want 1", listCalls.Load())
	}

	close(releaseJob)
	waitForSignal(t, secondCatchUp, "kicked catch-up")
	close(releaseSecond)
}

func TestRunLogsJobErrorsAndKeepsRunning(t *testing.T) {
	var listCalls atomic.Int32
	source := &fakeSource{fn: func(listCall) (opc.EventsPage, error) {
		listCalls.Add(1)
		return opc.EventsPage{NextSyncToken: "t1"}, nil
	}}
	store := &fakeStore{cursor: "start"}

	var buf bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&buf, nil))
	var runs atomic.Int32
	secondRun := make(chan struct{})
	b := New(Options{
		Source: source,
		Store:  store,
		Logger: logger,
		Jobs: []Job{{
			Name:     "failing-job",
			Interval: 10 * time.Millisecond,
			Run: func(context.Context) error {
				if runs.Add(1) == 2 {
					close(secondRun)
				}
				return errors.New("job failed")
			},
		}},
	})

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		b.Run(ctx)
	}()
	waitForSignal(t, secondRun, "second failing job run")
	cancel()
	<-done

	if !strings.Contains(buf.String(), "periodic job failed") {
		t.Fatalf("job error was not logged at error level:\n%s", buf.String())
	}
	if !strings.Contains(buf.String(), "job=failing-job") {
		t.Fatalf("job error log does not name the job:\n%s", buf.String())
	}
}

func waitForSignal(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
	}
}

func waitForValue[T any](t *testing.T, ch <-chan T, what string) T {
	t.Helper()
	select {
	case value := <-ch:
		return value
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
		var zero T
		return zero
	}
}

func TestCatchUpRecoversFromExpiredCursor(t *testing.T) {
	store := &fakeStore{cursor: "expired"}
	calls := 0
	source := &fakeSource{fn: func(call listCall) (opc.EventsPage, error) {
		calls++
		switch calls {
		case 1:
			if call.Token != "expired" {
				t.Errorf("first token = %q, want expired", call.Token)
			}
			return opc.EventsPage{}, opc.ErrCursorExpired
		case 2:
			if call.Token != "" {
				t.Errorf("fast-forward token = %q, want empty", call.Token)
			}
			return opc.EventsPage{
				Events:        []opc.Event{{Seq: "old"}},
				NextSyncToken: "t1",
				HasMore:       true,
			}, nil
		case 3:
			if call.Token != "t1" {
				t.Errorf("second fast-forward token = %q, want t1", call.Token)
			}
			return opc.EventsPage{NextSyncToken: "fresh", HasMore: false}, nil
		default:
			return opc.EventsPage{}, errors.New("unexpected extra ListEvents call")
		}
	}}
	b := New(Options{Source: source, Store: store, Logger: testLogger()})

	processed := 0
	b.process = func(context.Context, opc.Event) error {
		processed++
		return nil
	}
	err := b.catchUp(context.Background())
	if err != nil {
		t.Fatalf("catchUp: %v", err)
	}

	if processed != 0 {
		t.Fatalf("processed %d old events after cursor expiry, want 0", processed)
	}
	if !slices.Equal(store.sets, []string{"", "fresh"}) {
		t.Fatalf("cursor writes = %v, want [\"\" fresh]", store.sets)
	}
	if store.cursor != "fresh" {
		t.Fatalf("cursor = %q, want fresh", store.cursor)
	}
}
