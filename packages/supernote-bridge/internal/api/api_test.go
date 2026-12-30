package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/webhook"
)

const (
	testDeviceToken = "test-device-token"
	testAgentToken  = "test-agent-token"
)

type fakeResolver struct {
	mu    sync.Mutex
	files map[string]opc.Note
	calls []string
}

func (f *fakeResolver) FindAnyFile(_ context.Context, path string) (opc.Note, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, path)
	note, ok := f.files[path]
	if !ok {
		return opc.Note{}, opc.ErrNotFound
	}
	return note, nil
}

func newTestAPI(t *testing.T) (http.Handler, *state.Store, *fakeResolver) {
	t.Helper()
	store, err := state.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open test store: %v", err)
	}
	store.SetWebhookSubscribers([]state.WebhookSubscriber{{Name: "test-subscriber"}})
	t.Cleanup(func() { _ = store.Close() })

	resolver := &fakeResolver{files: map[string]opc.Note{
		"/NOTE/Note/DAILY.note": {FileID: "42", Path: "/NOTE/Note/DAILY.note"},
	}}
	handler, err := New(Options{
		Store:       store,
		DeviceToken: []byte(testDeviceToken),
		AgentToken:  []byte(testAgentToken),
		Resolver:    resolver,
		Logger:      slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return handler.Handler(), store, resolver
}

func dueEvents(t *testing.T, store *state.Store) []state.WebhookDelivery {
	t.Helper()
	deliveries, err := store.DueWebhookDeliveries(context.Background(), time.Now(), 100)
	if err != nil {
		t.Fatalf("read due webhook deliveries: %v", err)
	}
	return deliveries
}

func eventCounts(deliveries []state.WebhookDelivery) map[string]int {
	counts := make(map[string]int)
	for _, delivery := range deliveries {
		counts[delivery.EventType]++
	}
	return counts
}

func call(t *testing.T, handler http.Handler, method, path, token string, body any) (int, map[string]any) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal request body: %v", err)
		}
		reader = bytes.NewReader(encoded)
	}
	request := httptest.NewRequest(method, path, reader)
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	raw := recorder.Body.Bytes()
	if len(raw) == 0 {
		return recorder.Code, nil
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("%s %s returned non-JSON body %q: %v", method, path, raw, err)
	}
	return recorder.Code, decoded
}

func nestedMap(t *testing.T, value any, key string) map[string]any {
	t.Helper()
	m, ok := value.(map[string]any)
	if !ok {
		t.Fatalf("%s is %T, want an object", key, value)
	}
	return m
}

func nestedList(t *testing.T, response map[string]any, key string) []any {
	t.Helper()
	value, ok := response[key]
	if !ok {
		t.Fatalf("response has no %q: %v", key, response)
	}
	list, ok := value.([]any)
	if !ok {
		t.Fatalf("%s is %T, want an array", key, value)
	}
	return list
}

func TestNewRejectsIdenticalTokens(t *testing.T) {
	store, err := state.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open test store: %v", err)
	}
	defer func() { _ = store.Close() }()

	_, err = New(Options{Store: store, DeviceToken: []byte("same"), AgentToken: []byte("same")})
	if err == nil {
		t.Fatal("New accepted identical device and agent tokens")
	}
}

// TestAuthScopesAndHealth checks that the API rejects absent, malformed and
// wrong tokens, and that each role can reach only its own endpoints before any
// body is decoded.
func TestAuthScopesAndHealth(t *testing.T) {
	handler, _, _ := newTestAPI(t)

	request := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK || response.Body.String() != "ok\n" {
		t.Fatalf("healthz = %d %q, want 200 ok", response.Code, response.Body.String())
	}

	for _, tt := range []struct {
		name   string
		token  string
		method string
		path   string
	}{
		{name: "missing token", method: http.MethodGet, path: "/api/v1/reviews"},
		{name: "bad token", token: "not-a-token", method: http.MethodGet, path: "/api/v1/reviews"},
		{name: "wrong scheme", token: "Basic " + testAgentToken, method: http.MethodGet, path: "/api/v1/reviews"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			status, _ := call(t, handler, tt.method, tt.path, tt.token, nil)
			if status != http.StatusUnauthorized {
				t.Fatalf("status = %d, want 401", status)
			}
		})
	}

	for _, tt := range []struct {
		name   string
		token  string
		method string
		path   string
		body   any
	}{
		{name: "device cannot register review", token: testDeviceToken, method: http.MethodPost, path: "/api/v1/reviews", body: map[string]any{}},
		{name: "agent cannot create request", token: testAgentToken, method: http.MethodPost, path: "/api/v1/requests", body: map[string]any{}},
		{name: "device cannot claim request", token: testDeviceToken, method: http.MethodPost, path: "/api/v1/requests/req_x/claim", body: map[string]any{}},
		{name: "agent cannot decide review", token: testAgentToken, method: http.MethodPost, path: "/api/v1/reviews/rev_x/decision", body: map[string]any{}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			status, _ := call(t, handler, tt.method, tt.path, tt.token, tt.body)
			if status != http.StatusForbidden {
				t.Fatalf("status = %d, want 403", status)
			}
		})
	}

	for _, token := range []string{testDeviceToken, testAgentToken} {
		if status, _ := call(t, handler, http.MethodGet, "/api/v1/reviews", token, nil); status != http.StatusOK {
			t.Fatalf("list reviews as %q = %d, want 200", token, status)
		}
		if status, _ := call(t, handler, http.MethodGet, "/api/v1/requests", token, nil); status != http.StatusOK {
			t.Fatalf("list requests as %q = %d, want 200", token, status)
		}
	}
}

// TestReviewLifecycle walks a review from pending through changes_requested,
// a superseding v2, and approval. It also proves that decisions are final and
// that a superseding version must increase.
func TestReviewLifecycle(t *testing.T) {
	handler, store, _ := newTestAPI(t)

	status, response := call(t, handler, http.MethodPost, "/api/v1/reviews", testAgentToken, map[string]any{
		"title":     "Book review",
		"file_path": "/INBOX/Agent/Book v1.epub",
		"file_id":   "100",
		"version":   1,
		"origin":    "https://ampcode.com/threads/T-review",
		"notes":     "first pass",
	})
	if status != http.StatusCreated {
		t.Fatalf("create review status = %d, want 201: %v", status, response)
	}
	v1 := nestedMap(t, response["review"], "review")
	if v1["status"] != state.ReviewStatusPending || v1["version"].(float64) != 1 {
		t.Fatalf("created review = %v, want pending version 1", v1)
	}
	v1ID := v1["id"].(string)

	status, response = call(t, handler, http.MethodGet, "/api/v1/reviews/"+v1ID, testDeviceToken, nil)
	if status != http.StatusOK || nestedMap(t, response["review"], "review")["id"] != v1ID {
		t.Fatalf("get review = %d %v, want the review", status, response)
	}
	if status, _ := call(t, handler, http.MethodGet, "/api/v1/reviews/rev_missing", testAgentToken, nil); status != http.StatusNotFound {
		t.Fatalf("missing review = %d, want 404", status)
	}

	status, response = call(t, handler, http.MethodGet, "/api/v1/reviews?status=pending", testDeviceToken, nil)
	if status != http.StatusOK || len(nestedList(t, response, "reviews")) != 1 {
		t.Fatalf("pending reviews = %d %v, want one", status, response)
	}

	status, response = call(t, handler, http.MethodPost, "/api/v1/reviews/"+v1ID+"/decision", testDeviceToken, map[string]any{
		"decision": state.ReviewStatusChangesRequested,
		"note":     "PRIVATE DECISION NOTE",
	})
	if status != http.StatusOK {
		t.Fatalf("changes_requested status = %d, want 200: %v", status, response)
	}
	changed := nestedMap(t, response["review"], "review")
	if changed["status"] != state.ReviewStatusChangesRequested ||
		changed["decision_note"] != "PRIVATE DECISION NOTE" ||
		changed["decided_at"] == nil {
		t.Fatalf("changes_requested review = %v", changed)
	}

	if status, _ := call(t, handler, http.MethodPost, "/api/v1/reviews/"+v1ID+"/decision", testDeviceToken,
		map[string]any{"decision": state.ReviewStatusApproved}); status != http.StatusConflict {
		t.Fatalf("second decision status = %d, want 409", status)
	}

	status, response = call(t, handler, http.MethodPost, "/api/v1/reviews", testAgentToken, map[string]any{
		"title":      "Book review",
		"file_path":  "/INBOX/Agent/Book v2.epub",
		"file_id":    "101",
		"version":    2,
		"origin":     "https://ampcode.com/threads/T-review",
		"supersedes": v1ID,
	})
	if status != http.StatusCreated {
		t.Fatalf("supersede status = %d, want 201: %v", status, response)
	}
	v2 := nestedMap(t, response["review"], "review")
	if v2["status"] != state.ReviewStatusPending || v2["supersedes"] != v1ID {
		t.Fatalf("v2 = %v, want pending superseding %s", v2, v1ID)
	}
	v2ID := v2["id"].(string)

	status, response = call(t, handler, http.MethodGet, "/api/v1/reviews?status=superseded", testAgentToken, nil)
	if status != http.StatusOK {
		t.Fatalf("superseded list = %d", status)
	}
	superseded := nestedList(t, response, "reviews")
	if len(superseded) != 1 {
		t.Fatalf("superseded reviews = %v, want one", superseded)
	}
	old := nestedMap(t, superseded[0], "review")
	if old["id"] != v1ID || old["superseded_by"] != v2ID {
		t.Fatalf("old review = %v, want superseded_by %s", old, v2ID)
	}

	if status, _ := call(t, handler, http.MethodPost, "/api/v1/reviews/"+v1ID+"/decision", testDeviceToken,
		map[string]any{"decision": state.ReviewStatusApproved}); status != http.StatusConflict {
		t.Fatalf("decision on superseded review = %d, want 409", status)
	}
	if status, _ := call(t, handler, http.MethodPost, "/api/v1/reviews", testAgentToken, map[string]any{
		"title":      "Book review",
		"file_path":  "/INBOX/Agent/Book v2-again.epub",
		"file_id":    "102",
		"version":    2,
		"origin":     "https://ampcode.com/threads/T-review",
		"supersedes": v2ID,
	}); status != http.StatusConflict {
		t.Fatalf("supersede with same version = %d, want 409", status)
	}

	status, response = call(t, handler, http.MethodPost, "/api/v1/reviews/"+v2ID+"/decision", testDeviceToken, map[string]any{
		"decision": state.ReviewStatusApproved,
		"note":     "PRIVATE APPROVAL NOTE",
	})
	if status != http.StatusOK || nestedMap(t, response["review"], "review")["status"] != state.ReviewStatusApproved {
		t.Fatalf("approve = %d %v, want approved", status, response)
	}

	status, response = call(t, handler, http.MethodGet, "/api/v1/reviews?status=approved", testAgentToken, nil)
	if status != http.StatusOK || len(nestedList(t, response, "reviews")) != 1 {
		t.Fatalf("approved reviews = %d %v, want one", status, response)
	}

	if status, _ := call(t, handler, http.MethodGet, "/api/v1/reviews?status=unknown", testAgentToken, nil); status != http.StatusBadRequest {
		t.Fatalf("unknown status filter = %d, want 400", status)
	}
	if status, _ := call(t, handler, http.MethodPost, "/api/v1/reviews/"+v1ID+"/decision", testDeviceToken,
		map[string]any{"decision": "maybe"}); status != http.StatusBadRequest {
		t.Fatalf("invalid decision = %d, want 400", status)
	}
	if status, _ := call(t, handler, http.MethodPost, "/api/v1/reviews", testAgentToken, map[string]any{
		"title": "missing version", "file_path": "/INBOX/Agent/x.epub", "file_id": "1", "origin": "thread",
	}); status != http.StatusBadRequest {
		t.Fatalf("missing version = %d, want 400", status)
	}
	if status, _ := call(t, handler, http.MethodPost, "/api/v1/reviews", testAgentToken, map[string]any{
		"title": "relative", "file_path": "INBOX/Agent/x.epub", "file_id": "1", "version": 1, "origin": "thread",
	}); status != http.StatusBadRequest {
		t.Fatalf("relative path = %d, want 400", status)
	}

	events := dueEvents(t, store)
	counts := eventCounts(events)
	if counts[state.WebhookReviewCreated] != 2 || counts[state.WebhookReviewDecided] != 2 {
		t.Fatalf("event counts = %v, want two created and two decided", counts)
	}
	decided := map[string]bool{}
	for _, event := range events {
		if event.EventType == state.WebhookReviewDecided {
			decided[event.ItemStatus] = true
		}
		if event.ItemKind != "review" {
			t.Fatalf("event item kind = %q, want review", event.ItemKind)
		}
		body, err := webhook.EventBody(event)
		if err != nil {
			t.Fatalf("encode event: %v", err)
		}
		if strings.Contains(string(body), "PRIVATE") {
			t.Fatalf("event body leaked note text: %s", body)
		}
	}
	if !decided[state.ReviewStatusChangesRequested] || !decided[state.ReviewStatusApproved] {
		t.Fatalf("decided statuses = %v, want approved and changes_requested", decided)
	}
}

// TestRequestLifecycle covers both scopes, best-effort file resolution,
// claiming, ownership on completion, and failing.
func TestRequestLifecycle(t *testing.T) {
	handler, store, resolver := newTestAPI(t)

	status, response := call(t, handler, http.MethodPost, "/api/v1/requests", testDeviceToken, map[string]any{
		"device_path": "/storage/emulated/0/Note/DAILY.note",
		"scope":       state.RequestScopePage,
		"page":        3,
		"instruction": "PRIVATE INSTRUCTION",
	})
	if status != http.StatusCreated {
		t.Fatalf("create page request = %d %v, want 201", status, response)
	}
	pageRequest := nestedMap(t, response["request"], "request")
	if pageRequest["opc_path"] != "/NOTE/Note/DAILY.note" ||
		pageRequest["file_id"] != "42" ||
		pageRequest["scope"] != state.RequestScopePage ||
		pageRequest["page"].(float64) != 3 ||
		pageRequest["status"] != state.RequestStatusOpen {
		t.Fatalf("page request = %v", pageRequest)
	}
	resolver.mu.Lock()
	resolvedPaths := append([]string(nil), resolver.calls...)
	resolver.mu.Unlock()
	if len(resolvedPaths) != 1 || resolvedPaths[0] != "/NOTE/Note/DAILY.note" {
		t.Fatalf("resolver calls = %v", resolvedPaths)
	}
	status, response = call(t, handler, http.MethodGet, "/api/v1/requests/"+pageRequest["id"].(string), testAgentToken, nil)
	if status != http.StatusOK || nestedMap(t, response["request"], "request")["id"] != pageRequest["id"] {
		t.Fatalf("get request = %d %v", status, response)
	}
	if status, _ := call(t, handler, http.MethodGet, "/api/v1/requests/req_missing", testAgentToken, nil); status != http.StatusNotFound {
		t.Fatalf("missing request = %d, want 404", status)
	}

	status, response = call(t, handler, http.MethodPost, "/api/v1/requests", testDeviceToken, map[string]any{
		"device_path": "/storage/emulated/0/Document/Book.pdf",
		"scope":       state.RequestScopeNotebook,
	})
	if status != http.StatusCreated {
		t.Fatalf("create notebook request = %d %v, want 201", status, response)
	}
	bookRequest := nestedMap(t, response["request"], "request")
	if bookRequest["opc_path"] != "/DOCUMENT/Document/Book.pdf" || bookRequest["file_id"] != "" {
		t.Fatalf("book request = %v, want mapped path and empty unresolved file id", bookRequest)
	}

	for _, tt := range []struct {
		name string
		body map[string]any
	}{
		{name: "page without number", body: map[string]any{"device_path": "/storage/emulated/0/Note/DAILY.note", "scope": state.RequestScopePage}},
		{name: "notebook with page", body: map[string]any{"device_path": "/storage/emulated/0/Note/DAILY.note", "scope": state.RequestScopeNotebook, "page": 1}},
		{name: "bad scope", body: map[string]any{"device_path": "/storage/emulated/0/Note/DAILY.note", "scope": "chapter"}},
		{name: "relative path", body: map[string]any{"device_path": "Note/DAILY.note", "scope": state.RequestScopePage, "page": 1}},
		{name: "missing path", body: map[string]any{"scope": state.RequestScopePage, "page": 1}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			status, _ := call(t, handler, http.MethodPost, "/api/v1/requests", testDeviceToken, tt.body)
			if status != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400", status)
			}
		})
	}

	status, response = call(t, handler, http.MethodGet, "/api/v1/requests?status=open", testAgentToken, nil)
	if status != http.StatusOK || len(nestedList(t, response, "requests")) != 2 {
		t.Fatalf("open requests = %d %v, want two", status, response)
	}

	pageID := pageRequest["id"].(string)
	status, response = call(t, handler, http.MethodPost, "/api/v1/requests/"+pageID+"/claim", testAgentToken,
		map[string]any{"agent": "agent-a"})
	if status != http.StatusOK {
		t.Fatalf("claim = %d %v, want 200", status, response)
	}
	claimed := nestedMap(t, response["request"], "request")
	if claimed["status"] != state.RequestStatusClaimed || claimed["claimed_by"] != "agent-a" {
		t.Fatalf("claimed request = %v", claimed)
	}
	if status, _ := call(t, handler, http.MethodPost, "/api/v1/requests/"+pageID+"/claim", testAgentToken,
		map[string]any{"agent": "agent-b"}); status != http.StatusConflict {
		t.Fatalf("second claim = %d, want 409", status)
	}
	if status, _ := call(t, handler, http.MethodPost, "/api/v1/requests/"+pageID+"/claim", testDeviceToken,
		map[string]any{"agent": "agent-a"}); status != http.StatusForbidden {
		t.Fatalf("device claim = %d, want 403", status)
	}

	if status, _ := call(t, handler, http.MethodPost, "/api/v1/requests/"+pageID+"/done", testAgentToken,
		map[string]any{"agent": "agent-b", "result": "/INBOX/Agent/Result.epub"}); status != http.StatusConflict {
		t.Fatalf("completion by wrong agent = %d, want 409", status)
	}
	status, response = call(t, handler, http.MethodPost, "/api/v1/requests/"+pageID+"/done", testAgentToken,
		map[string]any{"agent": "agent-a", "result": "/INBOX/Agent/Result.epub"})
	if status != http.StatusOK {
		t.Fatalf("completion = %d %v, want 200", status, response)
	}
	done := nestedMap(t, response["request"], "request")
	if done["status"] != state.RequestStatusDone || done["result"] != "/INBOX/Agent/Result.epub" || done["closed_at"] == nil {
		t.Fatalf("done request = %v", done)
	}
	if status, _ := call(t, handler, http.MethodPost, "/api/v1/requests/"+pageID+"/done", testAgentToken,
		map[string]any{"agent": "agent-a", "result": "again"}); status != http.StatusConflict {
		t.Fatalf("repeat completion = %d, want 409", status)
	}

	bookID := bookRequest["id"].(string)
	status, _ = call(t, handler, http.MethodPost, "/api/v1/requests/"+bookID+"/claim", testAgentToken,
		map[string]any{"agent": "agent-c"})
	if status != http.StatusOK {
		t.Fatalf("claim book request = %d, want 200", status)
	}
	status, response = call(t, handler, http.MethodPost, "/api/v1/requests/"+bookID+"/failed", testAgentToken,
		map[string]any{"agent": "agent-c", "reason": "page is unreadable"})
	if status != http.StatusOK || nestedMap(t, response["request"], "request")["status"] != state.RequestStatusFailed {
		t.Fatalf("fail request = %d %v, want failed", status, response)
	}

	status, response = call(t, handler, http.MethodGet, "/api/v1/requests?status=done", testAgentToken, nil)
	if status != http.StatusOK || len(nestedList(t, response, "requests")) != 1 {
		t.Fatalf("done requests = %d %v, want one", status, response)
	}
	if status, _ := call(t, handler, http.MethodGet, "/api/v1/requests?status=future", testAgentToken, nil); status != http.StatusBadRequest {
		t.Fatalf("unknown request status = %d, want 400", status)
	}

	if _, err := store.Request(context.Background(), pageID); err != nil {
		t.Fatalf("stored request: %v", err)
	}
	events := dueEvents(t, store)
	counts := eventCounts(events)
	wantCounts := map[string]int{
		state.WebhookRequestCreated:   2,
		state.WebhookRequestClaimed:   2,
		state.WebhookRequestCompleted: 1,
		state.WebhookRequestFailed:    1,
	}
	for eventType, want := range wantCounts {
		if counts[eventType] != want {
			t.Fatalf("event counts = %v, want %s=%d", counts, eventType, want)
		}
	}
	for _, event := range events {
		if event.ItemKind != "request" {
			t.Fatalf("event item kind = %q, want request", event.ItemKind)
		}
		body, err := webhook.EventBody(event)
		if err != nil {
			t.Fatalf("encode event: %v", err)
		}
		if strings.Contains(string(body), "PRIVATE") || strings.Contains(string(body), "unreadable") {
			t.Fatalf("event body leaked request text: %s", body)
		}
	}
}

// TestWikiRequestScope creates a wiki request with no device path or page,
// rejects the device fields, and leaves OPC file resolution untouched.
func TestWikiRequestScope(t *testing.T) {
	handler, _, resolver := newTestAPI(t)

	status, response := call(t, handler, http.MethodPost, "/api/v1/requests", testDeviceToken, map[string]any{
		"scope":       state.RequestScopeWiki,
		"instruction": "clean the wiki",
	})
	if status != http.StatusCreated {
		t.Fatalf("create wiki request = %d %v, want 201", status, response)
	}
	request := nestedMap(t, response["request"], "request")
	if request["scope"] != state.RequestScopeWiki ||
		request["status"] != state.RequestStatusOpen ||
		request["device_path"] != "" ||
		request["opc_path"] != "" ||
		request["file_id"] != "" ||
		request["page"].(float64) != 0 ||
		request["instruction"] != "clean the wiki" {
		t.Fatalf("wiki request = %v", request)
	}
	resolver.mu.Lock()
	resolvedPaths := append([]string(nil), resolver.calls...)
	resolver.mu.Unlock()
	if len(resolvedPaths) != 0 {
		t.Fatalf("resolver calls = %v, want none for a wiki request", resolvedPaths)
	}

	for _, tt := range []struct {
		name string
		body map[string]any
	}{
		{name: "wiki with device path", body: map[string]any{
			"scope": state.RequestScopeWiki, "device_path": "/storage/emulated/0/Note/DAILY.note",
		}},
		{name: "wiki with page", body: map[string]any{
			"scope": state.RequestScopeWiki, "page": 1,
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			status, _ := call(t, handler, http.MethodPost, "/api/v1/requests", testDeviceToken, tt.body)
			if status != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400", status)
			}
		})
	}
}

// TestRequestClaimRace sends concurrent claims and requires exactly one
// winner. A lost race is a 409, never a second successful claim.
func TestRequestClaimRace(t *testing.T) {
	handler, store, _ := newTestAPI(t)

	status, response := call(t, handler, http.MethodPost, "/api/v1/requests", testDeviceToken, map[string]any{
		"device_path": "/storage/emulated/0/Note/DAILY.note",
		"scope":       state.RequestScopePage,
		"page":        1,
	})
	if status != http.StatusCreated {
		t.Fatalf("create request = %d %v", status, response)
	}
	id := nestedMap(t, response["request"], "request")["id"].(string)

	const claimers = 8
	statuses := make(chan int, claimers)
	var wg sync.WaitGroup
	for i := 0; i < claimers; i++ {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			body, _ := json.Marshal(map[string]any{"agent": "agent-" + string(rune('a'+index))})
			request := httptest.NewRequest(http.MethodPost, "/api/v1/requests/"+id+"/claim", bytes.NewReader(body))
			request.Header.Set("Authorization", "Bearer "+testAgentToken)
			recorder := httptest.NewRecorder()
			handler.ServeHTTP(recorder, request)
			statuses <- recorder.Code
		}(i)
	}
	wg.Wait()
	close(statuses)

	winners := 0
	for code := range statuses {
		switch code {
		case http.StatusOK:
			winners++
		case http.StatusConflict:
		default:
			t.Fatalf("claim returned %d, want 200 or 409", code)
		}
	}
	if winners != 1 {
		t.Fatalf("successful claims = %d, want exactly 1", winners)
	}
	request, err := store.Request(context.Background(), id)
	if err != nil {
		t.Fatalf("read claimed request: %v", err)
	}
	if request.Status != state.RequestStatusClaimed || request.ClaimedBy == "" {
		t.Fatalf("stored request = %+v, want one claimant", request)
	}
}

func TestResolveFailureDoesNotDropRequest(t *testing.T) {
	handler, _, resolver := newTestAPI(t)
	resolver.mu.Lock()
	resolver.files = map[string]opc.Note{}
	resolver.mu.Unlock()

	status, response := call(t, handler, http.MethodPost, "/api/v1/requests", testDeviceToken, map[string]any{
		"device_path": "/storage/emulated/0/Note/UNKNOWN.note",
		"scope":       state.RequestScopeNotebook,
	})
	if status != http.StatusCreated {
		t.Fatalf("create with unresolved file = %d %v, want 201", status, response)
	}
	if nestedMap(t, response["request"], "request")["file_id"] != "" {
		t.Fatalf("request = %v, want empty file id", response)
	}
}
