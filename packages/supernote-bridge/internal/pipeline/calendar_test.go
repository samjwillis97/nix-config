package pipeline

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/caldav"
)

func TestCalendarAdapterPutEvent(t *testing.T) {
	type request struct {
		Method  string
		Path    string
		IfMatch string
		IfNone  string
		Body    string
	}
	var requests []request
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		requests = append(requests, request{
			Method:  r.Method,
			Path:    r.URL.Path,
			IfMatch: r.Header.Get("If-Match"),
			IfNone:  r.Header.Get("If-None-Match"),
			Body:    string(body),
		})
		switch len(requests) {
		case 1:
			w.Header().Set("ETag", `"v1"`)
			w.WriteHeader(http.StatusCreated)
		case 2:
			w.Header().Set("ETag", `"v2"`)
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusPreconditionFailed)
		}
	}))
	defer server.Close()

	client := caldav.NewClient(server.URL, "user", "password", server.Client())
	calendar := NewCalendar(client, caldav.Collection{
		Href:       "/calendars/events/",
		Name:       "Events",
		Components: []string{"VEVENT"},
	})
	event := caldav.Event{
		UID:     "supernote-abc@supernote",
		Summary: "Team meeting",
		Start:   time.Date(2026, time.January, 20, 9, 0, 0, 0, time.UTC),
	}
	ctx := context.Background()

	href, etag, err := calendar.PutEvent(ctx, event, "")
	if err != nil {
		t.Fatalf("PutEvent() error = %v", err)
	}
	if want := "/calendars/events/supernote-abc@supernote.ics"; href != want {
		t.Errorf("href = %q, want %q", href, want)
	}
	if etag != `"v1"` {
		t.Errorf("etag = %q, want %q", etag, `"v1"`)
	}
	if len(requests) != 1 {
		t.Fatalf("requests = %d, want 1", len(requests))
	}
	first := requests[0]
	if first.Method != http.MethodPut {
		t.Errorf("method = %q, want PUT", first.Method)
	}
	if want := "/calendars/events/supernote-abc@supernote.ics"; first.Path != want {
		t.Errorf("request path = %q, want %q", first.Path, want)
	}
	if first.IfNone != "*" {
		t.Errorf("If-None-Match = %q, want *", first.IfNone)
	}
	for _, want := range []string{"BEGIN:VEVENT", "UID:supernote-abc@supernote", "SUMMARY:Team meeting"} {
		if !strings.Contains(first.Body, want) {
			t.Errorf("request body is missing %q:\n%s", want, first.Body)
		}
	}

	href, etag, err = calendar.PutEvent(ctx, event, etag)
	if err != nil {
		t.Fatalf("second PutEvent() error = %v", err)
	}
	if href != "/calendars/events/supernote-abc@supernote.ics" || etag != `"v2"` {
		t.Errorf("second PutEvent() = (%q, %q), want the same href and etag v2", href, etag)
	}
	if got := requests[1].IfMatch; got != `"v1"` {
		t.Errorf("If-Match = %q, want %q", got, `"v1"`)
	}

	if _, _, err := calendar.PutEvent(ctx, event, `"stale"`); !errors.Is(err, caldav.ErrPreconditionFailed) {
		t.Errorf("stale PutEvent() error = %v, want caldav.ErrPreconditionFailed", err)
	}
}

func TestCalendarAdapterRejectsEmptyUID(t *testing.T) {
	calendar := NewCalendar(caldav.NewClient("https://example.com", "user", "password", nil), caldav.Collection{
		Href: "/calendars/events/",
	})
	if _, _, err := calendar.PutEvent(context.Background(), caldav.Event{}, ""); err == nil {
		t.Fatal("PutEvent() error = nil, want an empty UID error")
	}
}
