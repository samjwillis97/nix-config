package state

import (
	"context"
	"slices"
	"testing"
	"time"
)

// TestEnqueueWebhookFiltersEachSubscriberByEventType checks the outbox fan-out:
// an unfiltered subscriber receives every event, while a subscriber with an
// event filter receives only the listed types. The test enqueues one review and
// one request event directly so the filter is the only variable.
func TestEnqueueWebhookFiltersEachSubscriberByEventType(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t, t.TempDir(), fixedClock(testTime))
	store.SetWebhookSubscribers([]WebhookSubscriber{
		{Name: "all"},
		{Name: "reviews", Events: []string{WebhookReviewCreated, WebhookReviewDecided}},
		{Name: "requests", Events: []string{WebhookRequestCreated}},
	})

	if err := store.enqueueWebhook(ctx, WebhookReviewCreated, "review", "rev_1", ReviewStatusPending); err != nil {
		t.Fatalf("enqueue review.created: %v", err)
	}
	if err := store.enqueueWebhook(ctx, WebhookRequestCreated, "request", "req_1", RequestStatusOpen); err != nil {
		t.Fatalf("enqueue request.created: %v", err)
	}

	deliveries, err := store.DueWebhookDeliveries(ctx, testTime.Add(time.Minute), 100)
	if err != nil {
		t.Fatalf("read due deliveries: %v", err)
	}
	received := make(map[string][]string)
	for _, delivery := range deliveries {
		received[delivery.EventType] = append(received[delivery.EventType], delivery.Subscriber)
	}
	for _, subscribers := range received {
		slices.Sort(subscribers)
	}
	want := map[string][]string{
		WebhookReviewCreated:  {"all", "reviews"},
		WebhookRequestCreated: {"all", "requests"},
	}
	if len(received) != len(want) {
		t.Fatalf("event types = %v, want %v", received, want)
	}
	for eventType, subscribers := range want {
		if !slices.Equal(received[eventType], subscribers) {
			t.Errorf("%s subscribers = %v, want %v", eventType, received[eventType], subscribers)
		}
	}
}

// TestCreateWikiRequestHonoursSubscriberEventFilters checks the wiki command
// path: its request.created event reaches an unfiltered subscriber but never a
// subscriber filtered to review events, and the event names the wiki request.
func TestCreateWikiRequestHonoursSubscriberEventFilters(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t, t.TempDir(), fixedClock(testTime))
	store.SetWebhookSubscribers([]WebhookSubscriber{
		{Name: "all"},
		{Name: "reviews", Events: []string{WebhookReviewDecided}},
	})

	request, created, err := store.CreateWikiRequest(ctx, "clean the wiki")
	if err != nil {
		t.Fatalf("create wiki request: %v", err)
	}
	if !created {
		t.Fatal("wiki request was not created")
	}

	deliveries, err := store.DueWebhookDeliveries(ctx, testTime.Add(time.Minute), 100)
	if err != nil {
		t.Fatalf("read due deliveries: %v", err)
	}
	if len(deliveries) != 1 {
		t.Fatalf("deliveries = %+v, want one for the unfiltered subscriber", deliveries)
	}
	delivery := deliveries[0]
	if delivery.Subscriber != "all" || delivery.EventType != WebhookRequestCreated ||
		delivery.ItemID != request.ID || delivery.ItemKind != "request" {
		t.Fatalf("delivery = %+v, want request.created for %q to all", delivery, request.ID)
	}
}
