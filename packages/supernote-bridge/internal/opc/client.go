// Package opc provides a minimal client for the Open Private Cloud (OPC)
// MCP server used by supernote-bridge.
package opc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

// ErrCursorExpired is returned by ListEvents when OPC reports that the sync
// token is no longer valid (error code 410).
var ErrCursorExpired = errors.New("opc: sync token expired")

// Event is one entry from the OPC incremental event feed.
type Event struct {
	Seq           string
	EventType     string
	Actor         string
	EntityType    string
	EntityID      string
	RelatedFileID string
	Timestamp     int64
	Payload       json.RawMessage
}

// EventsPage is one page of the OPC incremental event feed.
type EventsPage struct {
	Events        []Event
	NextSyncToken string
	HasMore       bool
}

// Page is one page of a notebook transcript.
type Page struct {
	ID    string
	Index int
	Text  string
	// Date is the page's inferred date as YYYY-MM-DD, or empty when the
	// transcript has no page date header.
	Date string
}

// Client is an MCP client for one OPC server. It is safe for concurrent use.
type Client struct {
	mcpURL     string
	apiKey     string
	httpClient *http.Client

	initMu sync.Mutex // serializes initialization
	mu     sync.Mutex // guards the fields below
	// initialized records that initialize and notifications/initialized
	// completed. A server may not assign a session ID, so this is separate.
	initialized     bool
	sessionID       string
	protocolVersion string
	nextID          int64
}

// NewClient creates a client for the MCP endpoint at mcpURL. A nil httpClient
// uses a client with a 30 second timeout.
func NewClient(mcpURL, apiKey string, httpClient *http.Client) *Client {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 30 * time.Second}
	}
	return &Client{
		mcpURL:     mcpURL,
		apiKey:     apiKey,
		httpClient: httpClient,
	}
}

// ListEvents returns one page of the incremental event feed. An empty
// syncToken starts from retained history. An expired sync token yields an
// error that matches ErrCursorExpired with errors.Is.
func (c *Client) ListEvents(ctx context.Context, syncToken string, eventTypes, excludeActors []string, limit int) (EventsPage, error) {
	args := map[string]any{
		"event_types":    eventTypes,
		"exclude_actors": excludeActors,
		"limit":          limit,
	}
	if syncToken != "" {
		args["sync_token"] = syncToken
	}

	result, err := c.callTool(ctx, "list_events", args)
	if err != nil {
		return EventsPage{}, err
	}
	if err := c.toolError("list_events", result); err != nil {
		return EventsPage{}, err
	}

	raw := result.StructuredContent
	if isNull(raw) {
		text := strings.TrimSpace(result.text())
		if text == "" {
			return EventsPage{}, errors.New("opc: list_events: empty result")
		}
		raw = []byte(text)
	}

	var payload struct {
		Events        []eventPayload `json:"events"`
		NextSyncToken string         `json:"nextSyncToken"`
		HasMore       bool           `json:"hasMore"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return EventsPage{}, fmt.Errorf("opc: list_events: invalid result: %w", err)
	}

	page := EventsPage{
		NextSyncToken: payload.NextSyncToken,
		HasMore:       payload.HasMore,
	}
	for _, event := range payload.Events {
		page.Events = append(page.Events, Event{
			Seq:           string(event.Seq),
			EventType:     event.EventType,
			Actor:         event.Actor,
			EntityType:    event.EntityType,
			EntityID:      event.EntityID,
			RelatedFileID: string(event.RelatedFileID),
			Timestamp:     event.Timestamp,
			Payload:       rawPayload(event.Payload),
		})
	}
	return page, nil
}

// GetNotebookTranscript returns every page of the transcript for fileID.
func (c *Client) GetNotebookTranscript(ctx context.Context, fileID string) ([]Page, error) {
	result, err := c.callTool(ctx, "get_notebook_transcript", map[string]any{"file_id": fileID})
	if err != nil {
		return nil, err
	}
	if err := c.toolError("get_notebook_transcript", result); err != nil {
		return nil, err
	}

	if !isNull(result.StructuredContent) {
		if pages, ok, err := parseTranscriptPayload(result.StructuredContent); err != nil {
			return nil, fmt.Errorf("opc: get_notebook_transcript: %w", err)
		} else if ok {
			return pages, nil
		}
	}

	text := strings.TrimSpace(result.text())
	if text == "" {
		return nil, nil
	}
	if pages, ok, err := parseTranscriptPayload([]byte(text)); err != nil {
		return nil, fmt.Errorf("opc: get_notebook_transcript: %w", err)
	} else if ok {
		return pages, nil
	}
	// A JSON text block without a transcript carries no pages.
	if strings.HasPrefix(text, "{") || strings.HasPrefix(text, "[") || strings.HasPrefix(text, `"`) {
		return nil, nil
	}
	return parseTranscript(text), nil
}

type eventPayload struct {
	Seq           flexString      `json:"seq"`
	Timestamp     int64           `json:"timestamp"`
	EventType     string          `json:"eventType"`
	Actor         string          `json:"actor"`
	EntityType    string          `json:"entityType"`
	EntityID      string          `json:"entityId"`
	RelatedFileID flexString      `json:"relatedFileId"`
	Payload       json.RawMessage `json:"payload"`
}

// flexString accepts either a JSON string or a JSON number, since OPC
// serializes identifiers as strings but other MCP servers may not.
type flexString string

func (s *flexString) UnmarshalJSON(data []byte) error {
	data = bytes.TrimSpace(data)
	if bytes.Equal(data, []byte("null")) {
		*s = ""
		return nil
	}
	if len(data) > 0 && data[0] == '"' {
		var value string
		if err := json.Unmarshal(data, &value); err != nil {
			return err
		}
		*s = flexString(value)
		return nil
	}
	var number json.Number
	if err := json.Unmarshal(data, &number); err != nil {
		return fmt.Errorf("expected string or number, got %s", data)
	}
	*s = flexString(number.String())
	return nil
}

func rawPayload(raw json.RawMessage) json.RawMessage {
	if isNull(raw) {
		return nil
	}
	return raw
}
