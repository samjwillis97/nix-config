// Package webhook delivers the bridge's durable outbox events to subscribers.
// It is deliberately at-least-once: a crash after a successful request and
// before the delivery row is marked delivered repeats the event, and
// Idempotency-Key lets the receiver discard the duplicate.
package webhook

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

const (
	HeaderSignature   = "X-Supernote-Bridge-Signature"
	HeaderTimestamp   = "X-Supernote-Bridge-Timestamp"
	HeaderIdempotency = "Idempotency-Key"

	defaultPollInterval  = 5 * time.Second
	defaultRetryWindow   = time.Hour
	defaultMaxConcurrent = 8
	defaultHTTPTimeout   = 10 * time.Second
	maxResponseBytes     = 64 << 10
	minRetryDelay        = time.Second
	maxRetryDelay        = 10 * time.Minute
	backoffBase          = 2 * time.Second
)

// DeliveryStore is the outbox surface the dispatcher uses.
type DeliveryStore interface {
	DueWebhookDeliveries(ctx context.Context, now time.Time, limit int) ([]state.WebhookDelivery, error)
	MarkWebhookDelivered(ctx context.Context, eventID, subscriber string, now time.Time) error
	RescheduleWebhookDelivery(ctx context.Context, eventID, subscriber string, attempts int, next time.Time, lastError string) error
	FailWebhookDelivery(ctx context.Context, eventID, subscriber string, attempts int, lastError string) error
}

// Subscriber is one configured receiver. Both URL and Secret come from runtime
// secret files (OpenBao); neither is stored in the Nix store.
type Subscriber struct {
	Name   string
	URL    string
	Secret []byte
}

// Options configures a Dispatcher.
type Options struct {
	Store         DeliveryStore
	Subscribers   []Subscriber
	Client        *http.Client
	Logger        *slog.Logger
	Now           func() time.Time
	PollInterval  time.Duration
	RetryWindow   time.Duration
	MaxConcurrent int
}

// Dispatcher drains due deliveries.
type Dispatcher struct {
	store         DeliveryStore
	subscribers   map[string]Subscriber
	client        *http.Client
	log           *slog.Logger
	now           func() time.Time
	pollInterval  time.Duration
	retryWindow   time.Duration
	maxConcurrent int
}

// New validates the subscriber list and creates a Dispatcher.
func New(opts Options) (*Dispatcher, error) {
	if opts.Store == nil {
		return nil, errors.New("webhook: delivery store is nil")
	}
	subscribers := make(map[string]Subscriber, len(opts.Subscribers))
	for _, subscriber := range opts.Subscribers {
		name := strings.TrimSpace(subscriber.Name)
		if name == "" {
			return nil, errors.New("webhook: subscriber name is empty")
		}
		if _, exists := subscribers[name]; exists {
			return nil, fmt.Errorf("webhook: duplicate subscriber %q", name)
		}
		parsed, err := url.Parse(subscriber.URL)
		if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" {
			return nil, fmt.Errorf("webhook: subscriber %q URL must be http or https", name)
		}
		if len(subscriber.Secret) == 0 {
			return nil, fmt.Errorf("webhook: subscriber %q secret is empty", name)
		}
		subscriber.Name = name
		subscribers[name] = subscriber
	}

	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	client := opts.Client
	if client == nil {
		client = &http.Client{Timeout: defaultHTTPTimeout}
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	pollInterval := opts.PollInterval
	if pollInterval <= 0 {
		pollInterval = defaultPollInterval
	}
	retryWindow := opts.RetryWindow
	if retryWindow <= 0 {
		retryWindow = defaultRetryWindow
	}
	maxConcurrent := opts.MaxConcurrent
	if maxConcurrent <= 0 {
		maxConcurrent = defaultMaxConcurrent
	}
	return &Dispatcher{
		store:         opts.Store,
		subscribers:   subscribers,
		client:        client,
		log:           logger,
		now:           now,
		pollInterval:  pollInterval,
		retryWindow:   retryWindow,
		maxConcurrent: maxConcurrent,
	}, nil
}

// Run dispatches immediately and then on every poll interval until ctx ends.
func (d *Dispatcher) Run(ctx context.Context) {
	ticker := time.NewTicker(d.pollInterval)
	defer ticker.Stop()
	d.dispatchDue(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			d.dispatchDue(ctx)
		}
	}
}

func (d *Dispatcher) dispatchDue(ctx context.Context) {
	deliveries, err := d.store.DueWebhookDeliveries(ctx, d.now(), 200)
	if err != nil {
		if ctx.Err() == nil {
			d.log.Error("webhook outbox read failed", "error", err)
		}
		return
	}
	if len(deliveries) == 0 {
		return
	}

	sem := make(chan struct{}, d.maxConcurrent)
	var wg sync.WaitGroup
	for _, delivery := range deliveries {
		delivery := delivery
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			d.deliver(ctx, delivery)
		}()
	}
	wg.Wait()
}

func (d *Dispatcher) deliver(ctx context.Context, delivery state.WebhookDelivery) {
	subscriber, ok := d.subscribers[delivery.Subscriber]
	if !ok {
		d.fail(ctx, delivery, "subscriber is no longer configured")
		return
	}

	body, err := EventBody(delivery)
	if err != nil {
		d.fail(ctx, delivery, "event payload could not be encoded")
		return
	}
	timestamp := d.now().Unix()
	signature := Sign(subscriber.Secret, timestamp, body)

	request, err := http.NewRequestWithContext(ctx, http.MethodPost, subscriber.URL, bytes.NewReader(body))
	if err != nil {
		d.fail(ctx, delivery, "request could not be built")
		return
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set(HeaderSignature, signature)
	request.Header.Set(HeaderTimestamp, strconv.FormatInt(timestamp, 10))
	request.Header.Set(HeaderIdempotency, delivery.EventID)

	response, err := d.client.Do(request)
	if err != nil {
		d.retry(ctx, delivery, 0)
		return
	}
	defer func() { _ = response.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, maxResponseBytes))

	switch {
	case response.StatusCode >= 200 && response.StatusCode < 300:
		if err := d.store.MarkWebhookDelivered(ctx, delivery.EventID, delivery.Subscriber, d.now()); err != nil {
			d.log.Error("webhook delivery could not be marked delivered",
				"subscriber", delivery.Subscriber, "event_id", delivery.EventID)
		}
		d.log.Debug("webhook delivered", "subscriber", delivery.Subscriber, "event_id", delivery.EventID)
	case response.StatusCode == http.StatusTooManyRequests || response.StatusCode >= 500:
		d.retry(ctx, delivery, RetryAfter(response, d.now()))
	default:
		d.fail(ctx, delivery, "HTTP "+strconv.Itoa(response.StatusCode))
	}
}

func (d *Dispatcher) retry(ctx context.Context, delivery state.WebhookDelivery, retryAfter time.Duration) {
	attempts := delivery.Attempts + 1
	delay := Backoff(attempts)
	if retryAfter > 0 {
		delay = retryAfter
	}
	now := d.now()
	next := now.Add(delay)
	if !next.Before(delivery.EventCreatedAt.Add(d.retryWindow)) {
		d.fail(ctx, delivery, "retry window elapsed")
		return
	}
	if err := d.store.RescheduleWebhookDelivery(ctx, delivery.EventID, delivery.Subscriber, attempts, next, "delivery failed"); err != nil {
		d.log.Error("webhook retry could not be stored",
			"subscriber", delivery.Subscriber, "event_id", delivery.EventID)
		return
	}
	d.log.Warn("webhook delivery failed", "subscriber", delivery.Subscriber, "event_id", delivery.EventID)
}

func (d *Dispatcher) fail(ctx context.Context, delivery state.WebhookDelivery, reason string) {
	if err := d.store.FailWebhookDelivery(ctx, delivery.EventID, delivery.Subscriber, delivery.Attempts+1, reason); err != nil {
		d.log.Error("webhook failure could not be stored",
			"subscriber", delivery.Subscriber, "event_id", delivery.EventID)
		return
	}
	d.log.Warn("webhook delivery failed", "subscriber", delivery.Subscriber, "event_id", delivery.EventID)
}

// Event is the small event a subscriber receives. It intentionally carries no
// instruction, note or document text; subscribers fetch the item from the API
// with the agent token.
type Event struct {
	ID   string    `json:"id"`
	Type string    `json:"type"`
	Time time.Time `json:"time"`
	Item EventItem `json:"item"`
}

// EventItem identifies the changed item and its resulting status.
type EventItem struct {
	ID     string `json:"id"`
	Kind   string `json:"kind"`
	Status string `json:"status"`
}

// EventBody encodes the delivery's event. Field order is stable because the
// receiver signs the raw bytes it receives.
func EventBody(delivery state.WebhookDelivery) ([]byte, error) {
	body, err := json.Marshal(Event{
		ID:   delivery.EventID,
		Type: delivery.EventType,
		Time: delivery.EventCreatedAt.UTC(),
		Item: EventItem{
			ID:     delivery.ItemID,
			Kind:   delivery.ItemKind,
			Status: delivery.ItemStatus,
		},
	})
	if err != nil {
		return nil, err
	}
	return body, nil
}

// Sign returns the signature header value. The signed string is the decimal
// Unix timestamp, a period, and the exact raw body.
func Sign(secret []byte, timestamp int64, body []byte) string {
	mac := hmac.New(sha256.New, secret)
	_, _ = fmt.Fprintf(mac, "%d.", timestamp)
	_, _ = mac.Write(body)
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

// RetryAfter reads a Retry-After header in seconds or HTTP-date form.
func RetryAfter(response *http.Response, now time.Time) time.Duration {
	raw := strings.TrimSpace(response.Header.Get("Retry-After"))
	if raw == "" {
		return 0
	}
	if seconds, err := strconv.Atoi(raw); err == nil {
		if seconds < 0 {
			return 0
		}
		return time.Duration(seconds) * time.Second
	}
	when, err := http.ParseTime(raw)
	if err != nil {
		return 0
	}
	delay := when.Sub(now)
	if delay < 0 {
		return 0
	}
	return delay
}

// Backoff returns the exponential delay before the next attempt.
func Backoff(attempts int) time.Duration {
	if attempts < 1 {
		attempts = 1
	}
	delay := backoffBase
	for i := 1; i < attempts; i++ {
		delay *= 2
		if delay >= maxRetryDelay {
			return maxRetryDelay
		}
	}
	if delay < minRetryDelay {
		return minRetryDelay
	}
	return delay
}
