package opc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestListEventsInitializesSessionAndParsesStructuredContent(t *testing.T) {
	fake, server := newFakeServer(t, "json")
	fake.onTool = func(name string, args map[string]any) toolReply {
		if name != "list_events" {
			t.Errorf("tool name = %q, want list_events", name)
		}
		return toolReply{
			Text: "ignored because structuredContent is preferred",
			Structured: map[string]any{
				"success": true,
				"events": []any{
					map[string]any{
						"seq":           "42",
						"timestamp":     int64(1754321400000),
						"eventType":     "note.processing_completed",
						"actor":         "system:processor",
						"entityType":    "file",
						"entityId":      "42",
						"relatedFileId": "42",
						"payload":       map[string]any{"file_id": "42", "file_path": "/NOTE/Note.note"},
					},
				},
				"nextSyncToken": "v1:43",
				"hasMore":       true,
			},
		}
	}
	client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

	page, err := client.ListEvents(context.Background(), "", []string{"note.*"}, []string{"self"}, 200)
	if err != nil {
		t.Fatalf("ListEvents() error = %v", err)
	}
	if len(page.Events) != 1 {
		t.Fatalf("len(Events) = %d, want 1", len(page.Events))
	}
	event := page.Events[0]
	if event.Seq != "42" || event.EventType != "note.processing_completed" ||
		event.Actor != "system:processor" || event.EntityType != "file" ||
		event.EntityID != "42" || event.RelatedFileID != "42" ||
		event.Timestamp != 1754321400000 {
		t.Errorf("event = %+v, want populated envelope", event)
	}
	var payload map[string]any
	if err := json.Unmarshal(event.Payload, &payload); err != nil {
		t.Fatalf("unmarshal payload: %v", err)
	}
	if payload["file_id"] != "42" {
		t.Errorf("payload file_id = %v, want 42", payload["file_id"])
	}
	if page.NextSyncToken != "v1:43" || !page.HasMore {
		t.Errorf("page = %+v, want nextSyncToken v1:43 and hasMore", page)
	}

	requests, calls, initCount, initDone := fake.snapshot()
	if initCount != 1 || initDone != 1 {
		t.Errorf("initialize count = %d, initialized notifications = %d, want 1 and 1", initCount, initDone)
	}
	if len(requests) != 3 {
		t.Fatalf("request count = %d, want 3", len(requests))
	}
	wantMethods := []string{"initialize", "notifications/initialized", "tools/call"}
	if methods := fake.methods(); !reflect.DeepEqual(methods, wantMethods) {
		t.Errorf("methods = %v, want %v", methods, wantMethods)
	}
	for _, request := range requests {
		if request.Authorization != "Bearer "+testAPIKey {
			t.Errorf("%s Authorization = %q, want bearer key", request.Method, request.Authorization)
		}
		if request.Accept != "application/json, text/event-stream" {
			t.Errorf("%s Accept = %q", request.Method, request.Accept)
		}
		if request.ContentType != "application/json" {
			t.Errorf("%s Content-Type = %q", request.Method, request.ContentType)
		}
	}
	if requests[0].SessionID != "" {
		t.Errorf("initialize sent session ID %q, want none", requests[0].SessionID)
	}
	if requests[1].SessionID != "session-1" || requests[2].SessionID != "session-1" {
		t.Errorf("session IDs = %q, %q, want session-1", requests[1].SessionID, requests[2].SessionID)
	}
	if requests[1].ProtocolVersion != "2025-11-25" || requests[2].ProtocolVersion != "2025-11-25" {
		t.Errorf("protocol versions = %q, %q, want negotiated 2025-11-25",
			requests[1].ProtocolVersion, requests[2].ProtocolVersion)
	}

	if len(calls) != 1 {
		t.Fatalf("tool call count = %d, want 1", len(calls))
	}
	if _, ok := calls[0].Arguments["sync_token"]; ok {
		t.Errorf("empty sync_token was sent: %v", calls[0].Arguments)
	}
	if got := calls[0].Arguments["event_types"]; !reflect.DeepEqual(got, []any{"note.*"}) {
		t.Errorf("event_types = %#v", got)
	}
	if got := calls[0].Arguments["exclude_actors"]; !reflect.DeepEqual(got, []any{"self"}) {
		t.Errorf("exclude_actors = %#v", got)
	}
	if got := calls[0].Arguments["limit"]; got != float64(200) {
		t.Errorf("limit = %#v, want 200", got)
	}

	if _, err := client.ListEvents(context.Background(), "v1:43", []string{"file.created"}, nil, 50); err != nil {
		t.Fatalf("second ListEvents() error = %v", err)
	}
	requests, calls, initCount, _ = fake.snapshot()
	if initCount != 1 || len(requests) != 4 {
		t.Errorf("second call re-initialized: init count = %d, requests = %d", initCount, len(requests))
	}
	if len(calls) != 2 {
		t.Fatalf("tool call count = %d, want 2", len(calls))
	}
	if got := calls[1].Arguments["sync_token"]; got != "v1:43" {
		t.Errorf("sync_token = %#v, want v1:43", got)
	}
	if got := calls[1].Arguments["event_types"]; !reflect.DeepEqual(got, []any{"file.created"}) {
		t.Errorf("event_types = %#v", got)
	}
	if got := calls[1].Arguments["limit"]; got != float64(50) {
		t.Errorf("limit = %#v, want 50", got)
	}
}

func TestListEventsParsesSSEAndTextFallback(t *testing.T) {
	fake, server := newFakeServer(t, "sse")
	text := `{"success":true,"events":[{"seq":7,"timestamp":123,"eventType":"file.created","actor":"device:SN1","entityType":"file","entityId":"7","relatedFileId":7,"payload":{"name":"a.note"}}],"nextSyncToken":"v1:8","hasMore":false}`
	fake.onTool = func(name string, args map[string]any) toolReply {
		return toolReply{Text: text}
	}
	client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

	page, err := client.ListEvents(context.Background(), "", nil, nil, 100)
	if err != nil {
		t.Fatalf("ListEvents() error = %v", err)
	}
	if len(page.Events) != 1 {
		t.Fatalf("len(Events) = %d, want 1", len(page.Events))
	}
	event := page.Events[0]
	if event.Seq != "7" || event.RelatedFileID != "7" {
		t.Errorf("numeric IDs = %q, %q, want 7 and 7", event.Seq, event.RelatedFileID)
	}
	if event.EventType != "file.created" || event.Timestamp != 123 {
		t.Errorf("event = %+v", event)
	}
	if page.NextSyncToken != "v1:8" || page.HasMore {
		t.Errorf("page = %+v", page)
	}
}

func TestToolErrors(t *testing.T) {
	tests := []struct {
		name          string
		reply         toolReply
		rpcErr        *rpcError
		wantExpired   bool
		wantSubstring string
	}{
		{
			name:        "isError expired",
			reply:       toolReply{Text: "sync token expired (410)", IsError: true},
			wantExpired: true,
		},
		{
			name:          "isError generic",
			reply:         toolReply{Text: "boom", IsError: true},
			wantSubstring: "boom",
		},
		{
			name: "structured success false 410",
			reply: toolReply{Structured: map[string]any{
				"success":   false,
				"errorCode": "410",
				"errorMsg":  "Sync token expired",
			}},
			wantExpired: true,
		},
		{
			name: "structured success false 400",
			reply: toolReply{Structured: map[string]any{
				"success":   false,
				"errorCode": "400",
				"errorMsg":  "Invalid sync_token",
			}},
			wantSubstring: "Invalid sync_token",
		},
		{
			name:        "JSON-RPC 410",
			rpcErr:      &rpcError{Code: 410, Message: "Gone"},
			wantExpired: true,
		},
		{
			name:          "JSON-RPC invalid params",
			rpcErr:        &rpcError{Code: -32602, Message: "Invalid params"},
			wantSubstring: "Invalid params",
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fake, server := newFakeServer(t, "json")
			fake.onTool = func(name string, args map[string]any) toolReply {
				return test.reply
			}
			fake.toolRPCErr = test.rpcErr
			client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

			_, err := client.ListEvents(context.Background(), "", nil, nil, 10)
			if err == nil {
				t.Fatal("ListEvents() error = nil, want error")
			}
			if got := errors.Is(err, ErrCursorExpired); got != test.wantExpired {
				t.Errorf("errors.Is(err, ErrCursorExpired) = %v, want %v (err = %v)", got, test.wantExpired, err)
			}
			if test.wantSubstring != "" && !strings.Contains(err.Error(), test.wantSubstring) {
				t.Errorf("error = %q, want substring %q", err, test.wantSubstring)
			}
			if strings.Contains(err.Error(), testAPIKey) {
				t.Errorf("error leaked API key: %v", err)
			}
		})
	}
}

func TestStaleSessionReinitializesOnce(t *testing.T) {
	t.Run("successful retry", func(t *testing.T) {
		fake, server := newFakeServer(t, "json")
		fake.staleOnce = true
		fake.onTool = func(name string, args map[string]any) toolReply {
			return toolReply{Structured: map[string]any{"success": true, "events": []any{}}}
		}
		client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

		if _, err := client.ListEvents(context.Background(), "", nil, nil, 10); err != nil {
			t.Fatalf("ListEvents() error = %v", err)
		}

		_, calls, initCount, initDone := fake.snapshot()
		if initCount != 2 || initDone != 2 {
			t.Errorf("initialize count = %d, initialized notifications = %d, want 2 and 2", initCount, initDone)
		}
		if len(calls) != 2 {
			t.Fatalf("tool call attempts = %d, want 2", len(calls))
		}
		if calls[0].SessionID != "session-1" || calls[1].SessionID != "session-2" {
			t.Errorf("session IDs = %q, %q, want session-1 then session-2", calls[0].SessionID, calls[1].SessionID)
		}
		wantMethods := []string{
			"initialize", "notifications/initialized", "tools/call",
			"initialize", "notifications/initialized", "tools/call",
		}
		if methods := fake.methods(); !reflect.DeepEqual(methods, wantMethods) {
			t.Errorf("methods = %v, want %v", methods, wantMethods)
		}
	})

	t.Run("persistent 404", func(t *testing.T) {
		fake, server := newFakeServer(t, "json")
		fake.always404 = true
		client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

		if _, err := client.ListEvents(context.Background(), "", nil, nil, 10); err == nil {
			t.Fatal("ListEvents() error = nil, want error")
		}

		_, calls, initCount, _ := fake.snapshot()
		if initCount != 2 {
			t.Errorf("initialize count = %d, want exactly 2", initCount)
		}
		if len(calls) != 2 {
			t.Errorf("tool call attempts = %d, want exactly 2", len(calls))
		}
	})
}

func TestListEventsDoesNotWaitForSSEStreamToClose(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var request struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
		}
		_ = json.Unmarshal(body, &request)

		switch request.Method {
		case "initialize":
			w.Header().Set("Mcp-Session-Id", "session-1")
			writeSSE(w, request.ID, map[string]any{"protocolVersion": "2025-06-18"})
		case "notifications/initialized":
			w.WriteHeader(http.StatusAccepted)
		case "tools/call":
			writeSSE(w, request.ID, map[string]any{
				"content": []map[string]any{{"type": "text", "text": "ignored"}},
				"structuredContent": map[string]any{
					"success": true,
					"events":  []any{},
				},
			})
			w.(http.Flusher).Flush()
			// Keep the stream open until the client closes the response body.
			<-r.Context().Done()
		default:
			http.Error(w, "unknown method", http.StatusBadRequest)
		}
	}))
	defer server.Close()

	client := NewClient(server.URL, testAPIKey, &http.Client{Timeout: 2 * time.Second})
	done := make(chan error, 1)
	go func() {
		_, err := client.ListEvents(context.Background(), "", nil, nil, 10)
		done <- err
	}()

	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("ListEvents() error = %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("ListEvents blocked on an SSE stream that stayed open")
	}
}

func writeSSE(w http.ResponseWriter, id json.RawMessage, result any) {
	data, _ := json.Marshal(rpcResultEnvelope{JSONRPC: "2.0", ID: id, Result: result})
	w.Header().Set("Content-Type", "text/event-stream")
	_, _ = fmt.Fprintf(w, "event: message\ndata: %s\n\n", data)
}

func TestAuthorizationHeaderAndRedaction(t *testing.T) {
	fake, server := newFakeServer(t, "json")
	fake.httpStatus = http.StatusUnauthorized
	fake.httpBody = "invalid API key " + testAPIKey
	client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

	_, err := client.ListEvents(context.Background(), "", nil, nil, 10)
	if err == nil {
		t.Fatal("ListEvents() error = nil, want error")
	}
	if strings.Contains(err.Error(), testAPIKey) {
		t.Errorf("error leaked API key: %v", err)
	}
	if !strings.Contains(err.Error(), "[REDACTED]") {
		t.Errorf("error = %q, want redacted key", err)
	}

	requests, _, _, _ := fake.snapshot()
	if len(requests) != 1 {
		t.Fatalf("request count = %d, want 1", len(requests))
	}
	if requests[0].Authorization != "Bearer "+testAPIKey {
		t.Errorf("Authorization = %q", requests[0].Authorization)
	}
	if requests[0].Accept != "application/json, text/event-stream" {
		t.Errorf("Accept = %q", requests[0].Accept)
	}
	if requests[0].ContentType != "application/json" {
		t.Errorf("Content-Type = %q", requests[0].ContentType)
	}
}
