package opc

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
)

const (
	mcpProtocolVersion = "2025-06-18"
	mcpClientName      = "supernote-bridge"
	mcpClientVersion   = "0.1.0"
)

type initializeParams struct {
	ProtocolVersion string         `json:"protocolVersion"`
	Capabilities    map[string]any `json:"capabilities"`
	ClientInfo      clientInfo     `json:"clientInfo"`
}

type clientInfo struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

type rpcRequest struct {
	JSONRPC string `json:"jsonrpc"`
	ID      int64  `json:"id,omitempty"`
	Method  string `json:"method"`
	Params  any    `json:"params,omitempty"`
}

type rpcMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  json.RawMessage `json:"result"`
	Error   *rpcError       `json:"error"`
}

type rpcError struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
}

type httpStatusError struct {
	Status int
	Body   string
}

func (e *httpStatusError) Error() string {
	if e.Body == "" {
		return fmt.Sprintf("HTTP %d", e.Status)
	}
	return fmt.Sprintf("HTTP %d: %s", e.Status, e.Body)
}

type contentBlock struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type toolResult struct {
	Content           []contentBlock  `json:"content"`
	StructuredContent json.RawMessage `json:"structuredContent"`
	IsError           bool            `json:"isError"`
}

func (r *toolResult) text() string {
	var parts []string
	for _, block := range r.Content {
		if block.Type == "text" && block.Text != "" {
			parts = append(parts, block.Text)
		}
	}
	return strings.Join(parts, "\n")
}

func (c *Client) nextRequestID() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.nextID++
	return c.nextID
}

func (c *Client) ensureInitialized(ctx context.Context) (string, error) {
	c.mu.Lock()
	if c.initialized {
		sessionID := c.sessionID
		c.mu.Unlock()
		return sessionID, nil
	}
	c.mu.Unlock()

	c.initMu.Lock()
	defer c.initMu.Unlock()

	c.mu.Lock()
	if c.initialized {
		sessionID := c.sessionID
		c.mu.Unlock()
		return sessionID, nil
	}
	c.mu.Unlock()

	sessionID, protocolVersion, err := c.initialize(ctx)
	if err != nil {
		return "", err
	}

	c.mu.Lock()
	c.sessionID = sessionID
	c.protocolVersion = protocolVersion
	c.initialized = true
	c.mu.Unlock()
	return sessionID, nil
}

func (c *Client) initialize(ctx context.Context) (string, string, error) {
	id := c.nextRequestID()
	params := initializeParams{
		ProtocolVersion: mcpProtocolVersion,
		Capabilities:    map[string]any{},
		ClientInfo: clientInfo{
			Name:    mcpClientName,
			Version: mcpClientVersion,
		},
	}

	message, sessionID, err := c.roundTrip(ctx, id, "initialize", params, "", "")
	if err != nil {
		return "", "", fmt.Errorf("opc: initialize: %w", err)
	}
	if message.Error != nil {
		return "", "", fmt.Errorf("opc: initialize: %w", c.rpcError(message.Error))
	}

	protocolVersion := mcpProtocolVersion
	if !isNull(message.Result) {
		var result struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		if err := json.Unmarshal(message.Result, &result); err != nil {
			return "", "", fmt.Errorf("opc: initialize: invalid result: %w", err)
		}
		if result.ProtocolVersion != "" {
			protocolVersion = result.ProtocolVersion
		}
	}

	if err := c.notifyInitialized(ctx, sessionID, protocolVersion); err != nil {
		return "", "", fmt.Errorf("opc: initialize: %w", err)
	}
	return sessionID, protocolVersion, nil
}

func (c *Client) notifyInitialized(ctx context.Context, sessionID, protocolVersion string) error {
	body, err := json.Marshal(rpcRequest{JSONRPC: "2.0", Method: "notifications/initialized"})
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, c.mcpURL, bytes.NewReader(body))
	if err != nil {
		return err
	}
	c.setHeaders(request, sessionID, protocolVersion)

	response, err := c.httpClient.Do(request)
	if err != nil {
		return fmt.Errorf("notifications/initialized: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode > 299 {
		return &httpStatusError{
			Status: response.StatusCode,
			Body:   c.responseSnippet(response),
		}
	}
	_, _ = io.Copy(io.Discard, response.Body)
	return nil
}

func (c *Client) callTool(ctx context.Context, name string, args any) (*toolResult, error) {
	params := map[string]any{
		"name":      name,
		"arguments": args,
	}

	for attempt := 0; ; attempt++ {
		sessionID, err := c.ensureInitialized(ctx)
		if err != nil {
			return nil, err
		}

		c.mu.Lock()
		protocolVersion := c.protocolVersion
		c.mu.Unlock()

		message, _, err := c.roundTrip(ctx, c.nextRequestID(), "tools/call", params, sessionID, protocolVersion)
		if err != nil {
			var statusError *httpStatusError
			if attempt == 0 && errors.As(err, &statusError) && statusError.Status == http.StatusNotFound {
				// The server no longer knows our session. Drop it and initialize
				// again exactly once for this call.
				c.resetSession(sessionID)
				continue
			}
			return nil, fmt.Errorf("opc: %s: %w", name, err)
		}
		if message.Error != nil {
			return nil, fmt.Errorf("opc: %s: %w", name, c.rpcError(message.Error))
		}
		if isNull(message.Result) {
			return nil, fmt.Errorf("opc: %s: missing result", name)
		}

		var result toolResult
		if err := json.Unmarshal(message.Result, &result); err != nil {
			return nil, fmt.Errorf("opc: %s: invalid result: %w", name, err)
		}
		return &result, nil
	}
}

func (c *Client) resetSession(sessionID string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.sessionID == sessionID {
		c.sessionID = ""
		c.protocolVersion = ""
		c.initialized = false
	}
}

func (c *Client) setHeaders(request *http.Request, sessionID, protocolVersion string) {
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json, text/event-stream")
	if c.apiKey != "" {
		request.Header.Set("Authorization", "Bearer "+c.apiKey)
	}
	if sessionID != "" {
		request.Header.Set("Mcp-Session-Id", sessionID)
	}
	if protocolVersion != "" {
		request.Header.Set("MCP-Protocol-Version", protocolVersion)
	}
}

// roundTrip sends one JSON-RPC request and returns its response message and the
// session ID the server assigned, if any.
func (c *Client) roundTrip(ctx context.Context, id int64, method string, params any, sessionID, protocolVersion string) (*rpcMessage, string, error) {
	body, err := json.Marshal(rpcRequest{JSONRPC: "2.0", ID: id, Method: method, Params: params})
	if err != nil {
		return nil, "", err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, c.mcpURL, bytes.NewReader(body))
	if err != nil {
		return nil, "", err
	}
	c.setHeaders(request, sessionID, protocolVersion)

	response, err := c.httpClient.Do(request)
	if err != nil {
		return nil, "", err
	}
	defer response.Body.Close()

	responseSessionID := response.Header.Get("Mcp-Session-Id")
	if response.StatusCode < 200 || response.StatusCode > 299 {
		return nil, responseSessionID, &httpStatusError{
			Status: response.StatusCode,
			Body:   c.responseSnippet(response),
		}
	}

	message, err := decodeResponse(response, id)
	if err != nil {
		return nil, responseSessionID, err
	}
	return message, responseSessionID, nil
}

func decodeResponse(response *http.Response, id int64) (*rpcMessage, error) {
	mediaType, _, _ := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if mediaType == "text/event-stream" {
		return decodeEventStream(response.Body, id)
	}

	body, err := io.ReadAll(response.Body)
	if err != nil {
		return nil, fmt.Errorf("read response: %w", err)
	}
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return nil, errors.New("empty response")
	}
	var message rpcMessage
	if err := json.Unmarshal(trimmed, &message); err != nil {
		if bytes.HasPrefix(trimmed, []byte("data:")) || bytes.HasPrefix(trimmed, []byte("event:")) {
			return decodeEventStream(bytes.NewReader(trimmed), id)
		}
		return nil, fmt.Errorf("invalid JSON response: %w", err)
	}
	if !idMatches(message.ID, id) {
		return nil, fmt.Errorf("response ID does not match request ID %d", id)
	}
	return &message, nil
}

// decodeEventStream returns the first JSON-RPC response whose ID matches the
// request. It reads only as far as that response, so a server that keeps its
// SSE stream open cannot block the call. Notifications and other messages are
// skipped.
func decodeEventStream(body io.Reader, id int64) (*rpcMessage, error) {
	reader := bufio.NewReader(body)
	var data []string

	for {
		line, err := reader.ReadString('\n')
		line = strings.TrimSuffix(line, "\n")
		line = strings.TrimSuffix(line, "\r")
		if line == "" {
			if message, ok := decodeSSEData(data, id); ok {
				return message, nil
			}
			data = nil
		} else if !strings.HasPrefix(line, ":") {
			field, value, found := strings.Cut(line, ":")
			if found && field == "data" {
				data = append(data, strings.TrimPrefix(value, " "))
			}
		}

		if err == nil {
			continue
		}
		if err == io.EOF {
			if message, ok := decodeSSEData(data, id); ok {
				return message, nil
			}
			return nil, errors.New("event stream contained no matching JSON-RPC response")
		}
		return nil, fmt.Errorf("read event stream: %w", err)
	}
}

func decodeSSEData(data []string, id int64) (*rpcMessage, bool) {
	if len(data) == 0 {
		return nil, false
	}
	var message rpcMessage
	if err := json.Unmarshal([]byte(strings.Join(data, "\n")), &message); err != nil {
		return nil, false
	}
	if !idMatches(message.ID, id) {
		return nil, false
	}
	return &message, true
}

func idMatches(raw json.RawMessage, id int64) bool {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 {
		return false
	}
	want := strconv.FormatInt(id, 10)
	var number json.Number
	if err := json.Unmarshal(raw, &number); err == nil {
		return number.String() == want
	}
	var text string
	if err := json.Unmarshal(raw, &text); err == nil {
		return text == want
	}
	return false
}

func (c *Client) rpcError(rpcErr *rpcError) error {
	message := c.redact(rpcErr.Message)
	if message == "" {
		message = "JSON-RPC error"
	}
	code := strconv.Itoa(rpcErr.Code)
	if isCursorExpired(code, message) {
		return fmt.Errorf("%w: %s", ErrCursorExpired, message)
	}
	return fmt.Errorf("JSON-RPC error %s: %s", code, message)
}

// toolError turns a tool result's error signalling into a Go error. OPC reports
// failures as success:false with errorCode/errorMsg in structured content,
// while other MCP servers use isError.
func (c *Client) toolError(name string, result *toolResult) error {
	text := c.redact(strings.TrimSpace(result.text()))
	details := c.errorDetails(result.StructuredContent)

	if result.IsError {
		message := text
		if message == "" {
			message = details.message
		}
		if message == "" {
			message = "tool call failed"
		}
		return c.toolErrorMessage(name, details.code, message)
	}

	if details.failed {
		message := details.message
		if message == "" {
			message = text
		}
		if message == "" {
			message = "tool call failed"
		}
		return c.toolErrorMessage(name, details.code, message)
	}

	// Without structured content, the text block may carry the JSON envelope.
	if isNull(result.StructuredContent) && text != "" {
		if textDetails := c.errorDetails([]byte(text)); textDetails.failed {
			message := textDetails.message
			if message == "" {
				message = "tool call failed"
			}
			return c.toolErrorMessage(name, textDetails.code, message)
		}
	}
	return nil
}

func (c *Client) toolErrorMessage(name, code, message string) error {
	if isCursorExpired(code, message) {
		return fmt.Errorf("%w: %s", ErrCursorExpired, message)
	}
	if code != "" {
		return fmt.Errorf("opc: %s: tool error %s: %s", name, code, message)
	}
	return fmt.Errorf("opc: %s: tool error: %s", name, message)
}

type errorDetails struct {
	failed  bool
	code    string
	message string
}

func (c *Client) errorDetails(raw json.RawMessage) errorDetails {
	var details errorDetails
	if isNull(raw) {
		return details
	}
	var payload struct {
		Success   *bool           `json:"success"`
		ErrorCode string          `json:"errorCode"`
		ErrorMsg  string          `json:"errorMsg"`
		Code      json.RawMessage `json:"code"`
		Message   string          `json:"message"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return details
	}

	details.code = payload.ErrorCode
	if details.code == "" {
		details.code = rawScalar(payload.Code)
	}
	if details.code == "200" {
		details.code = ""
	}
	details.code = c.redact(details.code)
	details.failed = (payload.Success != nil && !*payload.Success) ||
		details.code != "" || payload.ErrorMsg != ""
	details.message = payload.ErrorMsg
	if details.message == "" {
		details.message = payload.Message
	}
	details.message = c.redact(details.message)
	return details
}

func isCursorExpired(code, message string) bool {
	if strings.TrimSpace(code) == "410" {
		return true
	}
	text := strings.ToLower(code + " " + message)
	if strings.Contains(text, "410") {
		return true
	}
	if strings.Contains(text, "expired") {
		for _, term := range []string{"sync", "cursor", "token"} {
			if strings.Contains(text, term) {
				return true
			}
		}
	}
	return false
}

func rawScalar(raw json.RawMessage) string {
	raw = bytes.TrimSpace(raw)
	if isNull(raw) {
		return ""
	}
	var text string
	if err := json.Unmarshal(raw, &text); err == nil {
		return text
	}
	var number json.Number
	if err := json.Unmarshal(raw, &number); err == nil {
		return number.String()
	}
	return ""
}

func isNull(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null"))
}

func (c *Client) responseSnippet(response *http.Response) string {
	body, _ := io.ReadAll(io.LimitReader(response.Body, 1024))
	return c.redact(strings.TrimSpace(string(body)))
}

// redact keeps the API key out of every error derived from server text.
func (c *Client) redact(text string) string {
	if c.apiKey == "" || !strings.Contains(text, c.apiKey) {
		return text
	}
	return strings.ReplaceAll(text, c.apiKey, "[REDACTED]")
}
