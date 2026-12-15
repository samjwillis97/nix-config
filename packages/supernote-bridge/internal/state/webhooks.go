package state

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

// Webhook event types. Payloads carry only the item identity, kind and
// status; subscribers fetch instructions and notes from the API.
const (
	WebhookRequestCreated   = "request.created"
	WebhookRequestClaimed   = "request.claimed"
	WebhookRequestCompleted = "request.completed"
	WebhookRequestFailed    = "request.failed"
	WebhookReviewCreated    = "review.created"
	WebhookReviewDecided    = "review.decided"
)

// WebhookSubscriber is one configured outbox destination and the event types it
// receives. An empty Events list receives every event type, which is the
// unfiltered default.
type WebhookSubscriber struct {
	Name   string
	Events []string
}

// accepts reports whether the subscriber's event filter includes eventType.
// An empty filter accepts every event type.
func (s WebhookSubscriber) accepts(eventType string) bool {
	if len(s.Events) == 0 {
		return true
	}
	return slices.Contains(s.Events, eventType)
}

// WebhookDelivery is one pending outbound event for one subscriber.
type WebhookDelivery struct {
	EventID        string
	EventType      string
	ItemID         string
	ItemKind       string
	ItemStatus     string
	EventCreatedAt time.Time
	Subscriber     string
	Attempts       int
}

// ValidWebhookEventType reports whether the outbox can emit eventType.
func ValidWebhookEventType(eventType string) bool {
	switch eventType {
	case WebhookRequestCreated, WebhookRequestClaimed, WebhookRequestCompleted,
		WebhookRequestFailed, WebhookReviewCreated, WebhookReviewDecided:
		return true
	default:
		return false
	}
}

// enqueueWebhook writes one event and one pending delivery per configured
// subscriber whose event filter accepts the event type. The event row is
// recorded even when every subscriber filters it out. Callers invoke this
// inside the same transaction as the state change so an event cannot exist
// without its change, or the reverse.
func (d *data) enqueueWebhook(ctx context.Context, eventType, itemKind, itemID, itemStatus string) error {
	if len(d.subscribers) == 0 {
		return nil
	}
	if !ValidWebhookEventType(eventType) {
		return fmt.Errorf("invalid webhook event type %q", eventType)
	}
	if itemKind != "review" && itemKind != "request" {
		return fmt.Errorf("invalid webhook item kind %q", itemKind)
	}
	eventID, err := newAgentID("evt_")
	if err != nil {
		return err
	}
	now := d.now()
	if _, err := d.q.ExecContext(ctx,
		`INSERT INTO webhook_events (id, event_type, item_id, item_kind, item_status, created_at)
		 VALUES (?, ?, ?, ?, ?, ?)`,
		eventID, eventType, itemID, itemKind, itemStatus, formatTime(now)); err != nil {
		return fmt.Errorf("insert webhook event %q: %w", eventID, err)
	}
	for _, subscriber := range d.subscribers {
		name := strings.TrimSpace(subscriber.Name)
		if name == "" {
			continue
		}
		if !subscriber.accepts(eventType) {
			continue
		}
		if _, err := d.q.ExecContext(ctx,
			`INSERT INTO webhook_deliveries (
				event_id, subscriber, status, attempts, next_attempt_at,
				delivered_at, last_error
			) VALUES (?, ?, 'pending', 0, ?, '', '')`,
			eventID, name, formatTime(now)); err != nil {
			return fmt.Errorf("insert webhook delivery for %q: %w", name, err)
		}
	}
	return nil
}

// DueWebhookDeliveries returns pending deliveries whose next attempt is due,
// oldest first. The dispatcher is the only caller.
func (d *data) DueWebhookDeliveries(ctx context.Context, now time.Time, limit int) ([]WebhookDelivery, error) {
	if limit <= 0 {
		return nil, nil
	}
	rows, err := d.q.QueryContext(ctx,
		`SELECT e.id, e.event_type, e.item_id, e.item_kind, e.item_status, e.created_at,
			d.subscriber, d.attempts
		 FROM webhook_deliveries d
		 JOIN webhook_events e ON e.id = d.event_id
		 WHERE d.status = 'pending' AND d.next_attempt_at <= ?
		 ORDER BY d.next_attempt_at, e.created_at, d.subscriber
		 LIMIT ?`, formatTime(now), limit)
	if err != nil {
		return nil, fmt.Errorf("list due webhook deliveries: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var deliveries []WebhookDelivery
	for rows.Next() {
		var delivery WebhookDelivery
		var createdAt string
		if err := rows.Scan(
			&delivery.EventID, &delivery.EventType, &delivery.ItemID,
			&delivery.ItemKind, &delivery.ItemStatus, &createdAt,
			&delivery.Subscriber, &delivery.Attempts,
		); err != nil {
			return nil, fmt.Errorf("list due webhook deliveries: %w", err)
		}
		if delivery.EventCreatedAt, err = parseTime("webhook event created_at", createdAt); err != nil {
			return nil, err
		}
		deliveries = append(deliveries, delivery)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list due webhook deliveries: %w", err)
	}
	return deliveries, nil
}

// MarkWebhookDelivered records a successful delivery.
func (d *data) MarkWebhookDelivered(ctx context.Context, eventID, subscriber string, now time.Time) error {
	if err := validateWebhookKey(eventID, subscriber); err != nil {
		return err
	}
	result, err := d.q.ExecContext(ctx,
		`UPDATE webhook_deliveries
		 SET status = 'delivered', delivered_at = ?, last_error = ''
		 WHERE event_id = ? AND subscriber = ?`,
		formatTime(now), eventID, subscriber)
	if err != nil {
		return fmt.Errorf("mark webhook delivered: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("mark webhook delivered: %w", err)
	}
	if affected == 0 {
		return fmt.Errorf("webhook delivery %s/%s: %w", eventID, subscriber, ErrNotFound)
	}
	return nil
}

// RescheduleWebhookDelivery records a retryable failure.
func (d *data) RescheduleWebhookDelivery(ctx context.Context, eventID, subscriber string, attempts int, next time.Time, lastError string) error {
	if err := validateWebhookKey(eventID, subscriber); err != nil {
		return err
	}
	if attempts < 1 {
		return errors.New("webhook attempts must be at least 1")
	}
	result, err := d.q.ExecContext(ctx,
		`UPDATE webhook_deliveries
		 SET status = 'pending', attempts = ?, next_attempt_at = ?, last_error = ?
		 WHERE event_id = ? AND subscriber = ?`,
		attempts, formatTime(next), lastError, eventID, subscriber)
	if err != nil {
		return fmt.Errorf("reschedule webhook delivery: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("reschedule webhook delivery: %w", err)
	}
	if affected == 0 {
		return fmt.Errorf("webhook delivery %s/%s: %w", eventID, subscriber, ErrNotFound)
	}
	return nil
}

// FailWebhookDelivery records a permanent failure.
func (d *data) FailWebhookDelivery(ctx context.Context, eventID, subscriber string, attempts int, lastError string) error {
	if err := validateWebhookKey(eventID, subscriber); err != nil {
		return err
	}
	if attempts < 1 {
		return errors.New("webhook attempts must be at least 1")
	}
	result, err := d.q.ExecContext(ctx,
		`UPDATE webhook_deliveries
		 SET status = 'failed', attempts = ?, last_error = ?
		 WHERE event_id = ? AND subscriber = ?`,
		attempts, lastError, eventID, subscriber)
	if err != nil {
		return fmt.Errorf("fail webhook delivery: %w", err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("fail webhook delivery: %w", err)
	}
	if affected == 0 {
		return fmt.Errorf("webhook delivery %s/%s: %w", eventID, subscriber, ErrNotFound)
	}
	return nil
}

func validateWebhookKey(eventID, subscriber string) error {
	if strings.TrimSpace(eventID) == "" {
		return errors.New("webhook event id is empty")
	}
	if strings.TrimSpace(subscriber) == "" {
		return errors.New("webhook subscriber is empty")
	}
	return nil
}
