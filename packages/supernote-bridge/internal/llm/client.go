// Package llm provides a minimal OpenAI-compatible chat completions client
// for the bridge's page inference.
package llm

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Mode selects how the client asks the provider for structured output.
type Mode string

const (
	// ModeJSONSchema sends a JSON Schema with the request.
	ModeJSONSchema Mode = "json_schema"
	// ModeJSONObject asks for any JSON object.
	ModeJSONObject Mode = "json_object"
	// ModeNone sends no response format.
	ModeNone Mode = "none"
)

// ErrStructuredOutputUnsupported reports that a provider rejected a
// json_schema response format. Callers may retry with another mode.
var ErrStructuredOutputUnsupported = errors.New("llm: provider does not support json_schema structured output")

const (
	maxAttempts     = 3
	baseBackoff     = time.Second
	maxBackoff      = 20 * time.Second
	maxResponseBody = 1 << 20
	maxErrorDetail  = 500
	minRedactLength = 4
)

var (
	bearerTokenPattern = regexp.MustCompile(`(?i)(bearer\s+)[A-Za-z0-9._~+/-]+=*`)
	apiKeyPattern      = regexp.MustCompile(`\bsk-[A-Za-z0-9._-]{6,}\b`)
)

// Client is an OpenAI-compatible chat completions client. It is safe for
// concurrent use.
type Client struct {
	baseURL    string
	model      string
	apiKey     string
	mode       Mode
	httpClient *http.Client
	sleep      func(context.Context, time.Duration) error
	// sessionID is sent as x-opencode-session. OpenCode Go rejects requests
	// without a stable per-client session id with HTTP 400; other providers
	// ignore the header.
	sessionID string
}

// NewClient creates a client for the chat completions endpoint under baseURL.
// A nil httpClient uses a client with a 120 second timeout. The sleep function
// is injectable for tests.
func NewClient(baseURL, model, apiKey string, mode Mode, httpClient *http.Client) *Client {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 120 * time.Second}
	}
	return &Client{
		baseURL:    strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		model:      model,
		apiKey:     apiKey,
		mode:       mode,
		httpClient: httpClient,
		sleep:      sleepContext,
		sessionID:  newSessionID(),
	}
}

// Complete sends one system and one user message to the provider's chat
// completions endpoint and returns the assistant message text. schema is a
// JSON Schema object used in json_schema mode; it may be nil. schemaName names
// that schema.
func (c *Client) Complete(ctx context.Context, system, user string, schema json.RawMessage, schemaName string) (string, error) {
	request := chatRequest{
		Model: c.model,
		Messages: []chatMessage{
			{Role: "system", Content: system},
			{Role: "user", Content: user},
		},
	}
	switch c.mode {
	case ModeJSONSchema:
		request.ResponseFormat = &responseFormat{
			Type: string(ModeJSONSchema),
			JSONSchema: &jsonSchemaFormat{
				Name:   schemaName,
				Strict: true,
				Schema: schema,
			},
		}
	case ModeJSONObject:
		request.ResponseFormat = &responseFormat{Type: string(ModeJSONObject)}
	}

	body, err := json.Marshal(request)
	if err != nil {
		return "", fmt.Errorf("llm: encode request: %w", err)
	}

	for attempt := 1; attempt <= maxAttempts; attempt++ {
		text, retry, retryAfter, hasRetryAfter, err := c.do(ctx, body, system, user)
		if err == nil {
			return text, nil
		}
		if !retry || attempt == maxAttempts {
			return "", err
		}
		if err := c.sleep(ctx, backoffFor(attempt, retryAfter, hasRetryAfter)); err != nil {
			return "", fmt.Errorf("llm: wait before retry: %w", err)
		}
	}
	return "", errors.New("llm: chat completion exhausted retries")
}

type chatRequest struct {
	Model          string          `json:"model"`
	Messages       []chatMessage   `json:"messages"`
	ResponseFormat *responseFormat `json:"response_format,omitempty"`
}

type chatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type responseFormat struct {
	Type       string            `json:"type"`
	JSONSchema *jsonSchemaFormat `json:"json_schema,omitempty"`
}

type jsonSchemaFormat struct {
	Name   string          `json:"name"`
	Strict bool            `json:"strict"`
	Schema json.RawMessage `json:"schema"`
}

type chatResponse struct {
	Choices []struct {
		Message struct {
			Content json.RawMessage `json:"content"`
			Refusal *string         `json:"refusal"`
		} `json:"message"`
	} `json:"choices"`
	Error json.RawMessage `json:"error"`
}

func (c *Client) do(ctx context.Context, body []byte, system, user string) (string, bool, time.Duration, bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return "", false, 0, false, fmt.Errorf("llm: build request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	// A generic Go-http-client User-Agent is also unwelcome at OpenCode Go.
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("x-opencode-session", c.sessionID)
	if c.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.apiKey)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return "", false, 0, false, fmt.Errorf("llm: chat completion: %w", ctx.Err())
		}
		return "", true, 0, false, fmt.Errorf("llm: send chat completion: %w", err)
	}
	defer resp.Body.Close()

	data, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBody))
	if err != nil {
		if ctx.Err() != nil {
			return "", false, 0, false, fmt.Errorf("llm: chat completion: %w", ctx.Err())
		}
		return "", true, 0, false, fmt.Errorf("llm: read chat completion response: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		retry := resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500
		retryAfter, hasRetryAfter := parseRetryAfter(resp.Header.Get("Retry-After"))
		detail := c.providerDetail(data, system, user)
		if c.mode == ModeJSONSchema && resp.StatusCode == http.StatusBadRequest && structuredOutputRejected(data) {
			return "", retry, retryAfter, hasRetryAfter,
				fmt.Errorf("%w: HTTP %d: %s", ErrStructuredOutputUnsupported, resp.StatusCode, detail)
		}
		return "", retry, retryAfter, hasRetryAfter,
			fmt.Errorf("llm: chat completion: HTTP %d: %s", resp.StatusCode, detail)
	}

	var reply chatResponse
	if err := json.Unmarshal(data, &reply); err != nil {
		return "", false, 0, false, fmt.Errorf("llm: decode chat completion: %w", err)
	}
	if !isNull(reply.Error) {
		return "", false, 0, false, fmt.Errorf("llm: provider error: %s", c.providerDetail(data, system, user))
	}
	if len(reply.Choices) == 0 {
		return "", false, 0, false, errors.New("llm: chat completion returned no choices")
	}

	message := reply.Choices[0].Message
	content, err := decodeContent(message.Content)
	if err != nil {
		return "", false, 0, false, fmt.Errorf("llm: decode assistant message: %w", err)
	}
	if content == "" && message.Refusal != nil && *message.Refusal != "" {
		refusal := truncate(c.redact(*message.Refusal, system, user), maxErrorDetail)
		return "", false, 0, false, fmt.Errorf("llm: model refused the request: %s", refusal)
	}
	return content, false, 0, false, nil
}

// providerDetail extracts a short provider error message from a response body.
// The body can contain the request, so the key and prompts are redacted.
func (c *Client) providerDetail(data []byte, prompts ...string) string {
	var envelope struct {
		Error json.RawMessage `json:"error"`
	}
	var detail string
	if err := json.Unmarshal(data, &envelope); err == nil && !isNull(envelope.Error) {
		detail = providerErrorMessage(envelope.Error)
	}
	if detail == "" {
		detail = string(data)
	}
	detail = strings.TrimSpace(detail)
	if detail == "" {
		detail = "no response body"
	}
	return truncate(c.redact(detail, prompts...), maxErrorDetail)
}

func providerErrorMessage(raw json.RawMessage) string {
	var message string
	if err := json.Unmarshal(raw, &message); err == nil {
		return message
	}
	var fields struct {
		Message string `json:"message"`
		Type    string `json:"type"`
	}
	if err := json.Unmarshal(raw, &fields); err == nil {
		if fields.Message != "" {
			return fields.Message
		}
		if fields.Type != "" {
			return fields.Type
		}
	}
	return strings.TrimSpace(string(raw))
}

func (c *Client) redact(text string, prompts ...string) string {
	if c.apiKey != "" {
		text = strings.ReplaceAll(text, c.apiKey, "[REDACTED]")
	}
	for _, prompt := range prompts {
		// Very short prompts would redact ordinary words in provider messages
		// without protecting meaningful page text.
		if len(prompt) < minRedactLength {
			continue
		}
		text = strings.ReplaceAll(text, prompt, "[REDACTED]")
		// Raw (non-JSON) provider bodies can carry a JSON-escaped prompt.
		quoted := strconv.Quote(prompt)
		if escaped := quoted[1 : len(quoted)-1]; escaped != prompt {
			text = strings.ReplaceAll(text, escaped, "[REDACTED]")
		}
	}
	text = bearerTokenPattern.ReplaceAllString(text, "${1}[REDACTED]")
	return apiKeyPattern.ReplaceAllString(text, "[REDACTED]")
}

func decodeContent(raw json.RawMessage) (string, error) {
	if isNull(raw) {
		return "", nil
	}
	var text string
	if err := json.Unmarshal(raw, &text); err == nil {
		return text, nil
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &parts); err == nil {
		var joined strings.Builder
		for _, part := range parts {
			if part.Type == "text" || part.Type == "" {
				joined.WriteString(part.Text)
			}
		}
		return joined.String(), nil
	}
	return "", errors.New("content is neither a string nor an array of text parts")
}

// structuredOutputRejected reports whether a 400 body says response_format is
// unsupported, rather than merely invalid for another reason.
func structuredOutputRejected(data []byte) bool {
	lower := strings.ToLower(string(data))
	mentionsFormat := strings.Contains(lower, "response_format") ||
		strings.Contains(lower, "response format") ||
		strings.Contains(lower, "json_schema")
	if !mentionsFormat {
		return false
	}
	for _, hint := range []string{
		"unsupported",
		"not supported",
		"does not support",
		"doesn't support",
		"unknown",
		"unrecognized",
		"unrecognised",
		"not available",
		"not implemented",
	} {
		if strings.Contains(lower, hint) {
			return true
		}
	}
	return false
}

func parseRetryAfter(raw string) (time.Duration, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0, false
	}
	seconds, err := strconv.Atoi(raw)
	if err != nil || seconds < 0 {
		return 0, false
	}
	return time.Duration(seconds) * time.Second, true
}

func backoffFor(attempt int, retryAfter time.Duration, hasRetryAfter bool) time.Duration {
	wait := retryAfter
	if !hasRetryAfter {
		wait = baseBackoff << (attempt - 1)
	}
	if wait > maxBackoff {
		wait = maxBackoff
	}
	return wait
}

func sleepContext(ctx context.Context, wait time.Duration) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if wait <= 0 {
		return nil
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func isNull(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null"))
}

func truncate(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	return strings.ToValidUTF8(text[:limit], "") + "..."
}

const userAgent = "supernote-bridge/1.0"

// newSessionID returns a random identifier that is stable for one Client.
func newSessionID() string {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "supernote-bridge"
	}
	return "supernote-bridge-" + hex.EncodeToString(raw[:])
}
