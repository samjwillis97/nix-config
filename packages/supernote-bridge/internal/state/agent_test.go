package state

import (
	"context"
	"testing"
	"time"
)

// TestCreateWikiRequestAbandonsAfterSixDays checks the age boundary: a request
// exactly six days old still blocks, while one older is failed and replaced in
// the same pass. It uses a fixed store clock so the boundary is exact.
func TestCreateWikiRequestAbandonsAfterSixDays(t *testing.T) {
	ctx := context.Background()
	now := testTime
	store := openTestStore(t, t.TempDir(), func() time.Time { return now })
	store.SetWebhookSubscribers([]WebhookSubscriber{{Name: "test-subscriber"}})

	first, created, err := store.CreateWikiRequest(ctx, "clean the wiki")
	if err != nil || !created {
		t.Fatalf("create first wiki request = %+v, %v, %v", first, created, err)
	}

	now = testTime.Add(wikiRequestAbandonAfter - time.Second)
	fresh, created, err := store.CreateWikiRequest(ctx, "clean the wiki")
	if err != nil {
		t.Fatalf("create before the boundary: %v", err)
	}
	if created || fresh.ID != first.ID || fresh.Status != RequestStatusOpen {
		t.Fatalf("request before the boundary = %+v, created %v; want the existing open request", fresh, created)
	}
	if _, err := store.ClaimRequest(ctx, first.ID, "thread:test"); err != nil {
		t.Fatalf("claim first wiki request: %v", err)
	}

	now = testTime.Add(wikiRequestAbandonAfter)
	atBoundary, created, err := store.CreateWikiRequest(ctx, "clean the wiki")
	if err != nil {
		t.Fatalf("create at the boundary: %v", err)
	}
	if created || atBoundary.ID != first.ID || atBoundary.Status != RequestStatusClaimed {
		t.Fatalf("request at the boundary = %+v, created %v; want the existing claimed request", atBoundary, created)
	}

	now = testTime.Add(wikiRequestAbandonAfter + time.Second)
	next, created, err := store.CreateWikiRequest(ctx, "clean the wiki")
	if err != nil {
		t.Fatalf("create after the boundary: %v", err)
	}
	if !created || next.ID == first.ID || next.Status != RequestStatusOpen {
		t.Fatalf("request after the boundary = %+v, created %v; want a new open request", next, created)
	}

	abandoned, err := store.Request(ctx, first.ID)
	if err != nil {
		t.Fatalf("read abandoned request: %v", err)
	}
	if abandoned.Status != RequestStatusFailed ||
		abandoned.FailureReason != wikiRequestSupersededReason ||
		abandoned.ClosedAt.IsZero() {
		t.Fatalf("abandoned request = %+v, want failed with the superseded reason", abandoned)
	}

	deliveries, err := store.DueWebhookDeliveries(ctx, now.Add(time.Minute), 100)
	if err != nil {
		t.Fatalf("read webhook deliveries: %v", err)
	}
	counts := map[string]int{}
	for _, delivery := range deliveries {
		counts[delivery.EventType]++
	}
	if counts[WebhookRequestCreated] != 2 || counts[WebhookRequestFailed] != 1 {
		t.Fatalf("delivery counts = %v, want two created and one failed", counts)
	}
}

// TestCreateWikiRequestDeduplicates checks that one wiki request stays active
// until it is closed, and that a closed request no longer blocks the next one.
// It also checks the request carries no device file or page.
func TestCreateWikiRequestDeduplicates(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer func() { _ = store.Close() }()
	store.SetWebhookSubscribers([]WebhookSubscriber{{Name: "test-subscriber"}})
	ctx := context.Background()

	first, created, err := store.CreateWikiRequest(ctx, "clean the wiki")
	if err != nil {
		t.Fatalf("create first wiki request: %v", err)
	}
	if !created {
		t.Fatal("first wiki request was not created")
	}
	if first.Scope != RequestScopeWiki || first.Status != RequestStatusOpen {
		t.Fatalf("first request = %+v, want an open wiki request", first)
	}
	if first.DevicePath != "" || first.OPCPath != "" || first.FileID != "" || first.Page != 0 {
		t.Fatalf("first request = %+v, want no device path, file, or page", first)
	}
	if first.Instruction != "clean the wiki" {
		t.Fatalf("first instruction = %q, want the supplied instruction", first.Instruction)
	}

	duplicate, created, err := store.CreateWikiRequest(ctx, "clean the wiki")
	if err != nil {
		t.Fatalf("create duplicate wiki request: %v", err)
	}
	if created {
		t.Fatal("second wiki request was created while the first was open")
	}
	if duplicate.ID != first.ID {
		t.Fatalf("duplicate id = %q, want the active request %q", duplicate.ID, first.ID)
	}

	if _, err := store.ClaimRequest(ctx, first.ID, "thread:test"); err != nil {
		t.Fatalf("claim first wiki request: %v", err)
	}
	claimed, created, err := store.CreateWikiRequest(ctx, "clean the wiki")
	if err != nil {
		t.Fatalf("create while claimed: %v", err)
	}
	if created || claimed.Status != RequestStatusClaimed || claimed.ID != first.ID {
		t.Fatalf("claimed duplicate = %+v, created %v; want the existing claimed request", claimed, created)
	}

	if _, err := store.CompleteRequest(ctx, first.ID, "thread:test", "fixed two pages"); err != nil {
		t.Fatalf("complete first wiki request: %v", err)
	}
	next, created, err := store.CreateWikiRequest(ctx, "clean the wiki")
	if err != nil {
		t.Fatalf("create after completion: %v", err)
	}
	if !created || next.ID == first.ID {
		t.Fatalf("next request = %+v, created %v; want a new open request", next, created)
	}

	deliveries, err := store.DueWebhookDeliveries(ctx, time.Now().Add(time.Minute), 100)
	if err != nil {
		t.Fatalf("read webhook deliveries: %v", err)
	}
	createdEvents := 0
	for _, delivery := range deliveries {
		if delivery.EventType == WebhookRequestCreated && delivery.ItemKind == "request" {
			createdEvents++
		}
	}
	if createdEvents != 2 {
		t.Fatalf("request.created deliveries = %d, want one for each created request", createdEvents)
	}
}
