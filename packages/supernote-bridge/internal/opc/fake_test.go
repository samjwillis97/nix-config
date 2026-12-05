package opc

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

const testAPIKey = "sn_test_key"

type toolReply struct {
	Structured any
	Text       string
	IsError    bool
}

type toolCall struct {
	Name      string
	Arguments map[string]any
	SessionID string
}

type recordedRequest struct {
	Method          string
	SessionID       string
	Authorization   string
	ProtocolVersion string
	Accept          string
	ContentType     string
	Body            []byte
}

type fakeMCP struct {
	t    *testing.T
	mode string // "json" or "sse"

	initResult  map[string]any
	onTool      func(name string, args map[string]any) toolReply
	toolRPCErr  *rpcError
	httpStatus  int
	httpBody    string
	always404   bool
	staleOnce   bool
	mu          sync.Mutex
	sessions    map[string]bool
	nextSession int
	initCount   int
	initDone    int
	toolCalls   []toolCall
	requests    []recordedRequest
}

func newFakeServer(t *testing.T, mode string) (*fakeMCP, *httptest.Server) {
	t.Helper()
	fake := &fakeMCP{
		t:        t,
		mode:     mode,
		sessions: map[string]bool{},
		initResult: map[string]any{
			"protocolVersion": "2025-11-25",
			"capabilities":    map[string]any{},
			"serverInfo":      map[string]any{"name": "fake-opc", "version": "1.0"},
		},
	}
	server := httptest.NewServer(fake)
	t.Cleanup(server.Close)
	return fake, server
}

func (f *fakeMCP) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	var request struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      json.RawMessage `json:"id"`
		Method  string          `json:"method"`
		Params  json.RawMessage `json:"params"`
	}
	_ = json.Unmarshal(body, &request)

	f.mu.Lock()
	f.requests = append(f.requests, recordedRequest{
		Method:          request.Method,
		SessionID:       r.Header.Get("Mcp-Session-Id"),
		Authorization:   r.Header.Get("Authorization"),
		ProtocolVersion: r.Header.Get("MCP-Protocol-Version"),
		Accept:          r.Header.Get("Accept"),
		ContentType:     r.Header.Get("Content-Type"),
		Body:            body,
	})
	status, statusBody := f.httpStatus, f.httpBody
	f.mu.Unlock()

	if status != 0 {
		w.WriteHeader(status)
		_, _ = io.WriteString(w, statusBody)
		return
	}

	switch request.Method {
	case "initialize":
		f.mu.Lock()
		f.initCount++
		f.nextSession++
		sessionID := fmt.Sprintf("session-%d", f.nextSession)
		f.sessions[sessionID] = true
		result := f.initResult
		f.mu.Unlock()

		w.Header().Set("Mcp-Session-Id", sessionID)
		f.respondResult(w, request.ID, result)
	case "notifications/initialized":
		f.mu.Lock()
		f.initDone++
		f.mu.Unlock()
		w.WriteHeader(http.StatusAccepted)
	case "tools/call":
		f.handleToolCall(w, r, request.ID, request.Params)
	default:
		http.Error(w, "unknown method", http.StatusBadRequest)
	}
}

func (f *fakeMCP) handleToolCall(w http.ResponseWriter, r *http.Request, id, params json.RawMessage) {
	var call struct {
		Name      string         `json:"name"`
		Arguments map[string]any `json:"arguments"`
	}
	_ = json.Unmarshal(params, &call)

	f.mu.Lock()
	f.toolCalls = append(f.toolCalls, toolCall{
		Name:      call.Name,
		Arguments: call.Arguments,
		SessionID: r.Header.Get("Mcp-Session-Id"),
	})
	valid := f.sessions[r.Header.Get("Mcp-Session-Id")]
	if f.staleOnce {
		f.staleOnce = false
		valid = false
		delete(f.sessions, r.Header.Get("Mcp-Session-Id"))
	}
	if f.always404 {
		valid = false
	}
	rpcErr := f.toolRPCErr
	handler := f.onTool
	f.mu.Unlock()

	if !valid {
		http.Error(w, "session not found", http.StatusNotFound)
		return
	}
	if rpcErr != nil {
		f.respondError(w, id, rpcErr)
		return
	}
	if handler == nil {
		f.respondTool(w, id, toolReply{Structured: map[string]any{
			"success": true,
			"events":  []any{},
		}})
		return
	}
	f.respondTool(w, id, handler(call.Name, call.Arguments))
}

func (f *fakeMCP) respondTool(w http.ResponseWriter, id json.RawMessage, reply toolReply) {
	result := map[string]any{}
	if reply.Text != "" {
		result["content"] = []map[string]any{{"type": "text", "text": reply.Text}}
	}
	if reply.Structured != nil {
		result["structuredContent"] = reply.Structured
	}
	if reply.IsError {
		result["isError"] = true
	}
	f.respondResult(w, id, result)
}

type rpcResultEnvelope struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result"`
}

type rpcErrorEnvelope struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Error   *rpcError       `json:"error"`
}

func (f *fakeMCP) respondResult(w http.ResponseWriter, id json.RawMessage, result any) {
	data, err := json.Marshal(rpcResultEnvelope{JSONRPC: "2.0", ID: id, Result: result})
	if err != nil {
		f.t.Errorf("marshal response: %v", err)
		http.Error(w, "marshal response", http.StatusInternalServerError)
		return
	}
	f.writeResponse(w, data)
}

func (f *fakeMCP) respondError(w http.ResponseWriter, id json.RawMessage, rpcErr *rpcError) {
	data, err := json.Marshal(rpcErrorEnvelope{JSONRPC: "2.0", ID: id, Error: rpcErr})
	if err != nil {
		f.t.Errorf("marshal error: %v", err)
		http.Error(w, "marshal error", http.StatusInternalServerError)
		return
	}
	f.writeResponse(w, data)
}

func (f *fakeMCP) writeResponse(w http.ResponseWriter, data []byte) {
	if f.mode != "sse" {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(data)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.WriteHeader(http.StatusOK)
	// An unrelated notification must be skipped by the client.
	_, _ = io.WriteString(w, "event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\n\n")
	// Split the response across two data lines at a token boundary.
	const prefix = `{"jsonrpc":"2.0",`
	if len(data) > len(prefix) && string(data[:len(prefix)]) == prefix {
		_, _ = fmt.Fprintf(w, "event: message\ndata: %s\ndata: %s\n\n", prefix, data[len(prefix):])
		return
	}
	_, _ = fmt.Fprintf(w, "event: message\ndata: %s\n\n", data)
}

func (f *fakeMCP) snapshot() ([]recordedRequest, []toolCall, int, int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	requests := append([]recordedRequest(nil), f.requests...)
	calls := append([]toolCall(nil), f.toolCalls...)
	return requests, calls, f.initCount, f.initDone
}

func (f *fakeMCP) methods() []string {
	requests, _, _, _ := f.snapshot()
	methods := make([]string, len(requests))
	for i, request := range requests {
		methods[i] = request.Method
	}
	return methods
}
