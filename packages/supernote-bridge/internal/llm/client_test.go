package llm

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
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const testAPIKey = "sk-test-SUPERSECRET-0123456789"

func newTestClient(baseURL string, mode Mode) *Client {
	client := NewClient(baseURL, "test-model", testAPIKey, mode, nil)
	client.sleep = func(context.Context, time.Duration) error { return nil }
	return client
}

func writeBody(t *testing.T, w http.ResponseWriter, status int, body string) {
	t.Helper()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if _, err := io.WriteString(w, body); err != nil {
		t.Errorf("write response: %v", err)
	}
}

func TestCompleteRequestBodies(t *testing.T) {
	schema := json.RawMessage(`{"type":"object","properties":{"title":{"type":"string"}},"required":["title"],"additionalProperties":false}`)
	decodedSchema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"title": map[string]any{"type": "string"},
		},
		"required":             []any{"title"},
		"additionalProperties": false,
	}
	messages := []any{
		map[string]any{"role": "system", "content": "system prompt"},
		map[string]any{"role": "user", "content": "page text"},
	}

	tests := []struct {
		name       string
		mode       Mode
		schema     json.RawMessage
		schemaName string
		want       map[string]any
	}{
		{
			name:       "json_schema",
			mode:       ModeJSONSchema,
			schema:     schema,
			schemaName: "page_tasks",
			want: map[string]any{
				"model":    "test-model",
				"messages": messages,
				"response_format": map[string]any{
					"type": "json_schema",
					"json_schema": map[string]any{
						"name":   "page_tasks",
						"strict": true,
						"schema": decodedSchema,
					},
				},
			},
		},
		{
			name:       "json_object",
			mode:       ModeJSONObject,
			schema:     schema,
			schemaName: "ignored",
			want: map[string]any{
				"model":           "test-model",
				"messages":        messages,
				"response_format": map[string]any{"type": "json_object"},
			},
		},
		{
			name:       "none",
			mode:       ModeNone,
			schema:     schema,
			schemaName: "ignored",
			want: map[string]any{
				"model":    "test-model",
				"messages": messages,
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var got map[string]any
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPost {
					t.Errorf("method = %s, want POST", r.Method)
				}
				if gotAuth := r.Header.Get("Authorization"); gotAuth != "Bearer "+testAPIKey {
					t.Errorf("Authorization = %q, want bearer key", gotAuth)
				}
				if contentType := r.Header.Get("Content-Type"); contentType != "application/json" {
					t.Errorf("Content-Type = %q, want application/json", contentType)
				}
				body, err := io.ReadAll(r.Body)
				if err != nil {
					t.Errorf("read request body: %v", err)
				}
				if err := json.Unmarshal(body, &got); err != nil {
					t.Errorf("decode request body: %v", err)
				}
				writeBody(t, w, http.StatusOK, `{"choices":[{"message":{"content":"ok"}}]}`)
			}))
			t.Cleanup(server.Close)

			client := newTestClient(server.URL, tt.mode)
			text, err := client.Complete(context.Background(), "system prompt", "page text", tt.schema, tt.schemaName)
			if err != nil {
				t.Fatalf("Complete() error = %v", err)
			}
			if text != "ok" {
				t.Errorf("Complete() = %q, want ok", text)
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("request body = %#v, want %#v", got, tt.want)
			}
			if _, ok := got["temperature"]; ok {
				t.Errorf("request body includes temperature: %#v", got)
			}
			if tt.mode == ModeNone {
				if _, ok := got["response_format"]; ok {
					t.Errorf("none mode sent response_format: %#v", got["response_format"])
				}
			}
		})
	}
}

func TestCompleteContentForms(t *testing.T) {
	tests := []struct {
		name string
		body string
		want string
	}{
		{
			name: "plain string",
			body: `{"choices":[{"message":{"content":"hello"}}]}`,
			want: "hello",
		},
		{
			name: "array of text parts",
			body: `{"choices":[{"message":{"content":[` +
				`{"type":"text","text":"hello "},` +
				`{"type":"reasoning","text":"ignored"},` +
				`{"type":"text","text":"world"}]}}]}`,
			want: "hello world",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				writeBody(t, w, http.StatusOK, tt.body)
			}))
			t.Cleanup(server.Close)

			text, err := newTestClient(server.URL, ModeNone).Complete(context.Background(), "s", "u", nil, "")
			if err != nil {
				t.Fatalf("Complete() error = %v", err)
			}
			if text != tt.want {
				t.Errorf("Complete() = %q, want %q", text, tt.want)
			}
		})
	}
}

func TestCompleteRefusal(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeBody(t, w, http.StatusOK, `{"choices":[{"message":{"content":null,"refusal":"I cannot help with that."}}]}`)
	}))
	t.Cleanup(server.Close)

	text, err := newTestClient(server.URL, ModeNone).Complete(context.Background(), "s", "u", nil, "")
	if err == nil {
		t.Fatalf("Complete() = %q, want refusal error", text)
	}
	if !strings.Contains(strings.ToLower(err.Error()), "refus") {
		t.Errorf("error = %q, want it to mention refusal", err)
	}
}

func TestCompleteEmptyChoices(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeBody(t, w, http.StatusOK, `{"choices":[]}`)
	}))
	t.Cleanup(server.Close)

	_, err := newTestClient(server.URL, ModeNone).Complete(context.Background(), "s", "u", nil, "")
	if err == nil || !strings.Contains(err.Error(), "no choices") {
		t.Fatalf("Complete() error = %v, want no choices error", err)
	}
}

func TestCompleteProviderErrorWithHTTP200(t *testing.T) {
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		attempts.Add(1)
		writeBody(t, w, http.StatusOK, `{"error":{"message":"upstream overloaded","type":"server_error"}}`)
	}))
	t.Cleanup(server.Close)

	_, err := newTestClient(server.URL, ModeNone).Complete(context.Background(), "s", "u", nil, "")
	if err == nil || !strings.Contains(err.Error(), "upstream overloaded") {
		t.Fatalf("Complete() error = %v, want provider error", err)
	}
	if got := attempts.Load(); got != 1 {
		t.Errorf("attempts = %d, want 1", got)
	}
}

func TestCompleteRetries(t *testing.T) {
	t.Run("429 honors Retry-After", func(t *testing.T) {
		var attempts atomic.Int32
		var sleeps []time.Duration
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			if attempts.Add(1) == 1 {
				w.Header().Set("Retry-After", "2")
				writeBody(t, w, http.StatusTooManyRequests, `{"error":{"message":"rate limited"}}`)
				return
			}
			writeBody(t, w, http.StatusOK, `{"choices":[{"message":{"content":"done"}}]}`)
		}))
		t.Cleanup(server.Close)

		client := newTestClient(server.URL, ModeNone)
		client.sleep = func(_ context.Context, wait time.Duration) error {
			sleeps = append(sleeps, wait)
			return nil
		}
		text, err := client.Complete(context.Background(), "s", "u", nil, "")
		if err != nil {
			t.Fatalf("Complete() error = %v", err)
		}
		if text != "done" {
			t.Errorf("Complete() = %q, want done", text)
		}
		if got := attempts.Load(); got != 2 {
			t.Errorf("attempts = %d, want 2", got)
		}
		if !reflect.DeepEqual(sleeps, []time.Duration{2 * time.Second}) {
			t.Errorf("sleeps = %v, want [2s]", sleeps)
		}
	})

	t.Run("429 caps Retry-After at 20s", func(t *testing.T) {
		var attempts atomic.Int32
		var sleeps []time.Duration
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			if attempts.Add(1) == 1 {
				w.Header().Set("Retry-After", "100")
				writeBody(t, w, http.StatusTooManyRequests, `{"error":{"message":"rate limited"}}`)
				return
			}
			writeBody(t, w, http.StatusOK, `{"choices":[{"message":{"content":"done"}}]}`)
		}))
		t.Cleanup(server.Close)

		client := newTestClient(server.URL, ModeNone)
		client.sleep = func(_ context.Context, wait time.Duration) error {
			sleeps = append(sleeps, wait)
			return nil
		}
		if _, err := client.Complete(context.Background(), "s", "u", nil, ""); err != nil {
			t.Fatalf("Complete() error = %v", err)
		}
		if !reflect.DeepEqual(sleeps, []time.Duration{20 * time.Second}) {
			t.Errorf("sleeps = %v, want [20s]", sleeps)
		}
	})

	t.Run("503 then success", func(t *testing.T) {
		var attempts atomic.Int32
		var sleeps []time.Duration
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			if attempts.Add(1) == 1 {
				writeBody(t, w, http.StatusServiceUnavailable, `{"error":{"message":"try later"}}`)
				return
			}
			writeBody(t, w, http.StatusOK, `{"choices":[{"message":{"content":"done"}}]}`)
		}))
		t.Cleanup(server.Close)

		client := newTestClient(server.URL, ModeNone)
		client.sleep = func(_ context.Context, wait time.Duration) error {
			sleeps = append(sleeps, wait)
			return nil
		}
		if _, err := client.Complete(context.Background(), "s", "u", nil, ""); err != nil {
			t.Fatalf("Complete() error = %v", err)
		}
		if got := attempts.Load(); got != 2 {
			t.Errorf("attempts = %d, want 2", got)
		}
		if !reflect.DeepEqual(sleeps, []time.Duration{time.Second}) {
			t.Errorf("sleeps = %v, want [1s]", sleeps)
		}
	})

	t.Run("stops after three attempts", func(t *testing.T) {
		var attempts atomic.Int32
		var sleeps []time.Duration
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			attempts.Add(1)
			writeBody(t, w, http.StatusBadGateway, `{"error":{"message":"bad gateway"}}`)
		}))
		t.Cleanup(server.Close)

		client := newTestClient(server.URL, ModeNone)
		client.sleep = func(_ context.Context, wait time.Duration) error {
			sleeps = append(sleeps, wait)
			return nil
		}
		_, err := client.Complete(context.Background(), "s", "u", nil, "")
		if err == nil || !strings.Contains(err.Error(), "502") {
			t.Fatalf("Complete() error = %v, want HTTP 502", err)
		}
		if got := attempts.Load(); got != 3 {
			t.Errorf("attempts = %d, want 3", got)
		}
		if !reflect.DeepEqual(sleeps, []time.Duration{time.Second, 2 * time.Second}) {
			t.Errorf("sleeps = %v, want [1s 2s]", sleeps)
		}
	})
}

func TestCompleteDoesNotRetryClientErrors(t *testing.T) {
	for _, status := range []int{http.StatusBadRequest, http.StatusUnauthorized} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			var attempts atomic.Int32
			var sleeps []time.Duration
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				attempts.Add(1)
				writeBody(t, w, status, `{"error":{"message":"request rejected"}}`)
			}))
			t.Cleanup(server.Close)

			client := newTestClient(server.URL, ModeNone)
			client.sleep = func(_ context.Context, wait time.Duration) error {
				sleeps = append(sleeps, wait)
				return nil
			}
			_, err := client.Complete(context.Background(), "s", "u", nil, "")
			if err == nil || !strings.Contains(err.Error(), fmt.Sprintf("HTTP %d", status)) {
				t.Fatalf("Complete() error = %v, want HTTP %d", err, status)
			}
			if got := attempts.Load(); got != 1 {
				t.Errorf("attempts = %d, want 1", got)
			}
			if len(sleeps) != 0 {
				t.Errorf("sleeps = %v, want none", sleeps)
			}
		})
	}
}

type flakyTransport struct {
	mu       sync.Mutex
	attempts int
	failures int
	base     http.RoundTripper
}

func (f *flakyTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	f.mu.Lock()
	f.attempts++
	attempt := f.attempts
	f.mu.Unlock()
	if attempt <= f.failures {
		return nil, errors.New("connection reset by peer")
	}
	return f.base.RoundTrip(req)
}

func TestCompleteRetriesNetworkErrors(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeBody(t, w, http.StatusOK, `{"choices":[{"message":{"content":"recovered"}}]}`)
	}))
	t.Cleanup(server.Close)

	transport := &flakyTransport{failures: 1, base: http.DefaultTransport}
	client := NewClient(server.URL, "test-model", testAPIKey, ModeNone, &http.Client{Transport: transport})
	client.sleep = func(context.Context, time.Duration) error { return nil }

	text, err := client.Complete(context.Background(), "s", "u", nil, "")
	if err != nil {
		t.Fatalf("Complete() error = %v", err)
	}
	if text != "recovered" {
		t.Errorf("Complete() = %q, want recovered", text)
	}
	transport.mu.Lock()
	attempts := transport.attempts
	transport.mu.Unlock()
	if attempts != 2 {
		t.Errorf("attempts = %d, want 2", attempts)
	}
}

func TestCompleteCancelledDuringBackoff(t *testing.T) {
	var attempts atomic.Int32
	var sleeps []time.Duration
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		attempts.Add(1)
		writeBody(t, w, http.StatusServiceUnavailable, `{"error":{"message":"try later"}}`)
	}))
	t.Cleanup(server.Close)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	client := newTestClient(server.URL, ModeNone)
	client.sleep = func(ctx context.Context, wait time.Duration) error {
		sleeps = append(sleeps, wait)
		cancel()
		<-ctx.Done()
		return ctx.Err()
	}

	_, err := client.Complete(ctx, "s", "u", nil, "")
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("Complete() error = %v, want context.Canceled", err)
	}
	if got := attempts.Load(); got != 1 {
		t.Errorf("attempts = %d, want 1", got)
	}
	if len(sleeps) != 1 {
		t.Errorf("sleeps = %v, want one backoff", sleeps)
	}
}

func TestCompleteRedactsSecretsAndPrompts(t *testing.T) {
	const systemPrompt = "SYSTEM PROMPT SECRET"
	const pageText = "PAGE TEXT SECRET"

	tests := []struct {
		name   string
		status int
		body   string
		absent []string
	}{
		{
			name:   "api key echoed by provider",
			status: http.StatusUnauthorized,
			body:   `{"error":{"message":"Incorrect API key: ` + testAPIKey + ` (Authorization: Bearer ` + testAPIKey + `)"}}`,
			absent: []string{testAPIKey},
		},
		{
			name:   "api key echoed after retries",
			status: http.StatusInternalServerError,
			body:   `{"error":{"message":"failed with key ` + testAPIKey + `"}}`,
			absent: []string{testAPIKey},
		},
		{
			name:   "prompts echoed by provider",
			status: http.StatusBadRequest,
			body:   `{"error":{"message":"bad request: ` + systemPrompt + ` / ` + pageText + `"}}`,
			absent: []string{systemPrompt, pageText},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				writeBody(t, w, tt.status, tt.body)
			}))
			t.Cleanup(server.Close)

			_, err := newTestClient(server.URL, ModeNone).Complete(context.Background(), systemPrompt, pageText, nil, "")
			if err == nil {
				t.Fatal("Complete() error = nil, want error")
			}
			for _, secret := range tt.absent {
				if strings.Contains(err.Error(), secret) {
					t.Errorf("error leaks %q: %q", secret, err)
				}
			}
			if !strings.Contains(err.Error(), fmt.Sprintf("HTTP %d", tt.status)) {
				t.Errorf("error = %q, want HTTP status %d", err, tt.status)
			}
		})
	}
}

func TestCompleteStructuredOutputUnsupported(t *testing.T) {
	tests := []struct {
		name   string
		mode   Mode
		status int
		body   string
		want   bool
	}{
		{
			name:   "json_schema unsupported",
			mode:   ModeJSONSchema,
			status: http.StatusBadRequest,
			body:   `{"error":{"message":"response_format type json_schema is not supported"}}`,
			want:   true,
		},
		{
			name:   "json_schema unknown parameter",
			mode:   ModeJSONSchema,
			status: http.StatusBadRequest,
			body:   `{"error":{"message":"unknown parameter: response_format"}}`,
			want:   true,
		},
		{
			name:   "response format with space",
			mode:   ModeJSONSchema,
			status: http.StatusBadRequest,
			body:   `{"error":{"message":"unsupported response format"}}`,
			want:   true,
		},
		{
			name:   "invalid schema is not unsupported",
			mode:   ModeJSONSchema,
			status: http.StatusBadRequest,
			body:   `{"error":{"message":"response_format.json_schema.schema is invalid"}}`,
			want:   false,
		},
		{
			name:   "json_object rejection is not json_schema unsupported",
			mode:   ModeJSONObject,
			status: http.StatusBadRequest,
			body:   `{"error":{"message":"response_format is not supported"}}`,
			want:   false,
		},
		{
			name:   "non-400 is not unsupported",
			mode:   ModeJSONSchema,
			status: http.StatusUnauthorized,
			body:   `{"error":{"message":"response_format is not supported"}}`,
			want:   false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				writeBody(t, w, tt.status, tt.body)
			}))
			t.Cleanup(server.Close)

			_, err := newTestClient(server.URL, tt.mode).Complete(context.Background(), "s", "u", json.RawMessage(`{"type":"object"}`), "schema")
			if err == nil {
				t.Fatal("Complete() error = nil, want error")
			}
			if got := errors.Is(err, ErrStructuredOutputUnsupported); got != tt.want {
				t.Errorf("errors.Is(ErrStructuredOutputUnsupported) = %v, want %v (error: %v)", got, tt.want, err)
			}
		})
	}
}

func TestCompleteTrailingSlashBaseURL(t *testing.T) {
	var gotPath string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		writeBody(t, w, http.StatusOK, `{"choices":[{"message":{"content":"ok"}}]}`)
	}))
	t.Cleanup(server.Close)

	if _, err := newTestClient(server.URL+"/", ModeNone).Complete(context.Background(), "s", "u", nil, ""); err != nil {
		t.Fatalf("Complete() error = %v", err)
	}
	if gotPath != "/chat/completions" {
		t.Errorf("path = %q, want /chat/completions", gotPath)
	}
}

func TestNewClientDefaultTimeout(t *testing.T) {
	client := NewClient("https://example.invalid/v1", "model", "key", ModeNone, nil)
	if client.httpClient.Timeout != 120*time.Second {
		t.Errorf("default timeout = %v, want 120s", client.httpClient.Timeout)
	}
}

func TestCompleteSendsStableSessionAndUserAgent(t *testing.T) {
	var mu sync.Mutex
	var sessions, agents []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		sessions = append(sessions, r.Header.Get("x-opencode-session"))
		agents = append(agents, r.Header.Get("User-Agent"))
		mu.Unlock()
		writeBody(t, w, 200, `{"choices":[{"message":{"content":"ok"}}]}`)
	}))
	defer server.Close()

	first := newTestClient(server.URL, ModeNone)
	second := newTestClient(server.URL, ModeNone)
	for _, c := range []*Client{first, first, second} {
		if _, err := c.Complete(context.Background(), "s", "u", nil, ""); err != nil {
			t.Fatalf("Complete: %v", err)
		}
	}
	if sessions[0] == "" || sessions[0] != sessions[1] {
		t.Errorf("one client sent sessions %q and %q, want the same non-empty id", sessions[0], sessions[1])
	}
	if sessions[2] == sessions[0] {
		t.Errorf("two clients share session id %q", sessions[0])
	}
	for _, agent := range agents {
		if !strings.HasPrefix(agent, "supernote-bridge/") {
			t.Errorf("User-Agent = %q, want supernote-bridge/...", agent)
		}
	}
}
