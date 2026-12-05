// Package opc is the Open Private Cloud event API client.
//
// client_stub.go is a temporary placeholder so the bridge builds before the
// real OPC client package merges. The merge removes this file.
package opc

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
)

// ErrCursorExpired reports that a stored sync token is no longer valid.
var ErrCursorExpired = errors.New("opc: sync cursor expired")

// Event is one entry from the OPC event log.
type Event struct {
	Seq           string
	Timestamp     int64
	EventType     string
	Actor         string
	EntityType    string
	EntityID      string
	RelatedFileID string
	Payload       json.RawMessage
}

// EventsPage is one page of the OPC event log.
type EventsPage struct {
	Events        []Event
	NextSyncToken string
	HasMore       bool
}

// Client talks to the OPC MCP server.
type Client struct {
	mcpURL     string
	apiKey     string
	httpClient *http.Client
}

// NewClient creates an OPC event client.
func NewClient(mcpURL, apiKey string, httpClient *http.Client) *Client {
	return &Client{mcpURL: mcpURL, apiKey: apiKey, httpClient: httpClient}
}

// ListEvents lists events after syncToken.
func (c *Client) ListEvents(ctx context.Context, syncToken string, eventTypes, excludeActors []string, limit int) (EventsPage, error) {
	return EventsPage{}, errors.New("opc: placeholder client")
}
