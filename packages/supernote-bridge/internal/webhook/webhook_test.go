package webhook

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

func discardLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func createOutboxEvent(t *testing.T, subscribers []state.WebhookSubscriber) (*state.Store, state.WebhookDelivery) {
	t.Helper()
	store, err := state.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open state store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	store.SetWebhookSubscribers(subscribers)
	if _, err := store.CreateRequest(context.Background(), state.Request{
		DevicePath:  "/storage/emulated/0/Note/DAILY.note",
		OPCPath:     "/NOTE/Note/DAILY.note",
		Scope:       state.RequestScopePage,
		Page:        2,
		Instruction: "PRIVATE INSTRUCTION",
		Status:      state.RequestStatusOpen,
	}); err != nil {
		t.Fatalf("create request: %v", err)
	}
	deliveries, err := store.DueWebhookDeliveries(context.Background(), time.Now(), 10)
	if err != nil {
		t.Fatalf("read due deliveries: %v", err)
	}
	if len(deliveries) != 1 {
		t.Fatalf("due deliveries = %v, want one", deliveries)
	}
	return store, deliveries[0]
}

func TestFailedStateChangeDoesNotEnqueueEvent(t *testing.T) {
	store, err := state.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open state store: %v", err)
	}
	defer func() { _ = store.Close() }()
	store.SetWebhookSubscribers([]state.WebhookSubscriber{{Name: "test"}})
	ctx := context.Background()

	old, err := store.CreateReview(ctx, state.Review{
		Title:    "Book",
		FilePath: "/INBOX/Agent/Book v1.epub",
		FileID:   "1",
		Version:  1,
		Origin:   "thread:test",
		Status:   state.ReviewStatusPending,
	})
	if err != nil {
		t.Fatalf("create review: %v", err)
	}
	if _, err := store.CreateReview(ctx, state.Review{
		Title:        "Book",
		FilePath:     "/INBOX/Agent/Book v2.epub",
		FileID:       "2",
		Version:      1,
		Origin:       "thread:test",
		Status:       state.ReviewStatusPending,
		SupersedesID: old.ID,
	}); err == nil {
		t.Fatal("supersede with the same version succeeded")
	}
	deliveries, err := store.DueWebhookDeliveries(ctx, time.Now(), 10)
	if err != nil {
		t.Fatalf("read due deliveries: %v", err)
	}
	if len(deliveries) != 1 || deliveries[0].EventType != state.WebhookReviewCreated {
		t.Fatalf("deliveries = %v, want only the first review.created", deliveries)
	}
}

func TestEventBodyContainsOnlyIdentity(t *testing.T) {
	delivery := state.WebhookDelivery{
		EventID:        "evt_one",
		EventType:      state.WebhookReviewDecided,
		ItemID:         "rev_one",
		ItemKind:       "review",
		ItemStatus:     state.ReviewStatusApproved,
		EventCreatedAt: time.Date(2026, 12, 6, 1, 2, 3, 0, time.UTC),
	}
	body, err := EventBody(delivery)
	if err != nil {
		t.Fatalf("EventBody: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatalf("decode event: %v", err)
	}
	if len(decoded) != 4 {
		t.Fatalf("event keys = %v, want id, type, time, item", decoded)
	}
	for _, key := range []string{"id", "type", "time", "item"} {
		if _, ok := decoded[key]; !ok {
			t.Fatalf("event has no %q: %s", key, body)
		}
	}
	item := decoded["item"].(map[string]any)
	if len(item) != 3 || item["id"] != "rev_one" || item["kind"] != "review" || item["status"] != "approved" {
		t.Fatalf("item = %v", item)
	}
	if string(body) == "" || strings.Contains(string(body), "instruction") ||
		strings.Contains(string(body), "note") || strings.Contains(string(body), "content") ||
		strings.Contains(string(body), "PRIVATE") {
		t.Fatalf("event body carries item text: %s", body)
	}
}

func TestSignUsesTimestampAndRawBody(t *testing.T) {
	secret := []byte("signing-secret")
	body := []byte(`{"hello":"world"}`)
	got := Sign(secret, 1700000000, body)

	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte(`1700000000.{"hello":"world"}`))
	want := "sha256=" + hex.EncodeToString(mac.Sum(nil))
	if got != want {
		t.Fatalf("Sign = %q, want %q", got, want)
	}
	if Sign(secret, 1700000001, body) == got {
		t.Fatal("Sign did not include the timestamp")
	}
}

func TestRetryAfter(t *testing.T) {
	now := time.Date(2026, 12, 6, 1, 0, 0, 0, time.UTC)
	tests := []struct {
		name   string
		header string
		want   time.Duration
	}{
		{name: "seconds", header: "7", want: 7 * time.Second},
		{name: "http date", header: now.Add(30 * time.Second).Format(http.TimeFormat), want: 30 * time.Second},
		{name: "past date", header: now.Add(-time.Minute).Format(http.TimeFormat), want: 0},
		{name: "junk", header: "soon", want: 0},
		{name: "missing", header: "", want: 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			response := &http.Response{Header: http.Header{}}
			if tt.header != "" {
				response.Header.Set("Retry-After", tt.header)
			}
			if got := RetryAfter(response, now); got != tt.want {
				t.Fatalf("RetryAfter = %v, want %v", got, tt.want)
			}
		})
	}
}

// TestDispatcherRetriesWithSignature delivers to a receiver that returns 503
// once, then succeeds. It checks the signed string, timestamp and idempotency
// key on both attempts and requires the retry to carry the same raw body.
func TestDispatcherRetriesWithSignature(t *testing.T) {
	store, delivery := createOutboxEvent(t, []state.WebhookSubscriber{{Name: "test"}})
	secret := []byte("signing-secret")
	now := time.Now()

	var mu sync.Mutex
	attempts := 0
	var bodies [][]byte
	var signatures []string
	var timestamps []string
	var idempotency []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, "read", http.StatusBadRequest)
			return
		}
		mu.Lock()
		attempts++
		attempt := attempts
		bodies = append(bodies, raw)
		signatures = append(signatures, r.Header.Get(HeaderSignature))
		timestamps = append(timestamps, r.Header.Get(HeaderTimestamp))
		idempotency = append(idempotency, r.Header.Get(HeaderIdempotency))
		mu.Unlock()

		if attempt == 1 {
			w.Header().Set("Retry-After", "0")
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()

	dispatcher, err := New(Options{
		Store:       store,
		Subscribers: []Subscriber{{Name: "test", URL: server.URL, Secret: secret}},
		Client:      server.Client(),
		Logger:      discardLogger(),
		Now:         func() time.Time { return now },
		RetryWindow: time.Hour,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}

	dispatcher.dispatchDue(context.Background())
	mu.Lock()
	firstAttempts := attempts
	mu.Unlock()
	if firstAttempts != 1 {
		t.Fatalf("attempts after first dispatch = %d, want 1", firstAttempts)
	}
	due, err := store.DueWebhookDeliveries(context.Background(), now, 10)
	if err != nil {
		t.Fatalf("read due deliveries: %v", err)
	}
	if len(due) != 0 {
		t.Fatalf("delivery retried immediately: %v", due)
	}

	now = now.Add(3 * time.Second)
	dispatcher.dispatchDue(context.Background())
	mu.Lock()
	defer mu.Unlock()
	if attempts != 2 {
		t.Fatalf("attempts after retry = %d, want 2", attempts)
	}
	if len(bodies) != 2 || string(bodies[0]) != string(bodies[1]) {
		t.Fatalf("retry body differs: %q vs %q", bodies[0], bodies[1])
	}
	if idempotency[0] != delivery.EventID || idempotency[1] != delivery.EventID {
		t.Fatalf("idempotency keys = %v, want %s", idempotency, delivery.EventID)
	}
	for i := range signatures {
		timestamp, err := strconv.ParseInt(timestamps[i], 10, 64)
		if err != nil {
			t.Fatalf("timestamp %q: %v", timestamps[i], err)
		}
		want := Sign(secret, timestamp, bodies[i])
		if signatures[i] != want {
			t.Fatalf("signature %d = %q, want %q", i, signatures[i], want)
		}
	}

	due, err = store.DueWebhookDeliveries(context.Background(), now, 10)
	if err != nil {
		t.Fatalf("read due deliveries: %v", err)
	}
	if len(due) != 0 {
		t.Fatalf("delivered event is still due: %v", due)
	}
}
