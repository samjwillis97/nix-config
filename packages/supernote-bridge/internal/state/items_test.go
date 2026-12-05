package state

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestUpsertItemUpdatesInPlace(t *testing.T) {
	ctx := context.Background()
	now := testTime
	store := openTestStore(t, t.TempDir(), func() time.Time { return now })

	item := testItem("item-1")
	item.Text = "first"
	item.Quote = "quote one"
	item.Confidence = 0.42
	if err := store.UpsertItem(ctx, item); err != nil {
		t.Fatalf("UpsertItem: %v", err)
	}

	first, err := store.Item(ctx, item.ID)
	if err != nil {
		t.Fatalf("Item: %v", err)
	}
	if !first.CreatedAt.Equal(testTime) {
		t.Fatalf("created_at = %v, want %v", first.CreatedAt, testTime)
	}
	if !first.UpdatedAt.Equal(testTime) {
		t.Fatalf("updated_at = %v, want %v", first.UpdatedAt, testTime)
	}
	if first.Text != "first" || first.Quote != "quote one" || first.Confidence != 0.42 {
		t.Fatalf("stored item = %+v, want the first values", first)
	}

	now = now.Add(2 * time.Hour)
	item.Text = "second"
	item.Status = ItemStatusWritten
	item.CreatedAt = time.Time{}
	if err := store.UpsertItem(ctx, item); err != nil {
		t.Fatalf("second UpsertItem: %v", err)
	}

	second, err := store.Item(ctx, item.ID)
	if err != nil {
		t.Fatalf("Item after update: %v", err)
	}
	if second.Text != "second" {
		t.Fatalf("text after update = %q, want second", second.Text)
	}
	if second.Status != ItemStatusWritten {
		t.Fatalf("status after update = %q, want written", second.Status)
	}
	if !second.CreatedAt.Equal(testTime) {
		t.Fatalf("created_at after update = %v, want preserved %v", second.CreatedAt, testTime)
	}
	if !second.UpdatedAt.Equal(now) {
		t.Fatalf("updated_at after update = %v, want %v", second.UpdatedAt, now)
	}
	if count := countRows(t, store.db, "items"); count != 1 {
		t.Fatalf("item rows = %d, want 1", count)
	}
}

func TestItemsByPageAndStatusOrdering(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t, t.TempDir(), fixedClock(testTime))

	for _, id := range []string{"b", "a", "c"} {
		item := testItem(id)
		if id == "c" {
			item.Status = ItemStatusWritten
		}
		if err := store.UpsertItem(ctx, item); err != nil {
			t.Fatalf("UpsertItem %q: %v", id, err)
		}
	}
	otherPage := testItem("d")
	otherPage.PageID = "page-2"
	if err := store.UpsertItem(ctx, otherPage); err != nil {
		t.Fatalf("UpsertItem d: %v", err)
	}

	items, err := store.ItemsByPage(ctx, "file-1", "page-1")
	if err != nil {
		t.Fatalf("ItemsByPage: %v", err)
	}
	if got, want := itemIDs(items), []string{"a", "b", "c"}; !equalStrings(got, want) {
		t.Fatalf("ItemsByPage IDs = %v, want %v", got, want)
	}

	proposed, err := store.ItemsByStatus(ctx, ItemStatusProposed)
	if err != nil {
		t.Fatalf("ItemsByStatus(proposed): %v", err)
	}
	if got, want := itemIDs(proposed), []string{"a", "b", "d"}; !equalStrings(got, want) {
		t.Fatalf("proposed IDs = %v, want %v", got, want)
	}

	written, err := store.ItemsByStatus(ctx, ItemStatusWritten)
	if err != nil {
		t.Fatalf("ItemsByStatus(written): %v", err)
	}
	if got, want := itemIDs(written), []string{"c"}; !equalStrings(got, want) {
		t.Fatalf("written IDs = %v, want %v", got, want)
	}

	if _, err := store.ItemsByStatus(ctx, "done"); err == nil {
		t.Fatal("ItemsByStatus accepted an invalid status")
	}

	summaries, err := store.PageItemSummaries(ctx, "file-1", "page-1")
	if err != nil {
		t.Fatalf("PageItemSummaries: %v", err)
	}
	if len(summaries) != 3 {
		t.Fatalf("summary count = %d, want 3", len(summaries))
	}
	if summaries[0].ID != "a" || summaries[0].Kind != ItemKindTask ||
		summaries[0].Text != "text a" || summaries[0].Quote != "quote a" ||
		summaries[0].Status != ItemStatusProposed {
		t.Fatalf("first summary = %+v, want the values for item a", summaries[0])
	}
	if summaries[2].ID != "c" || summaries[2].Status != ItemStatusWritten {
		t.Fatalf("last summary = %+v, want written item c", summaries[2])
	}

	if err := store.SetItemStatus(ctx, "c", ItemStatusSuperseded); err != nil {
		t.Fatalf("SetItemStatus(c, superseded): %v", err)
	}
	items, err = store.ItemsByPage(ctx, "file-1", "page-1")
	if err != nil {
		t.Fatalf("ItemsByPage after supersede: %v", err)
	}
	if len(items) != 3 || items[2].Status != ItemStatusSuperseded {
		t.Fatalf("items after supersede = %+v, want all three with c superseded", items)
	}
	summaries, err = store.PageItemSummaries(ctx, "file-1", "page-1")
	if err != nil {
		t.Fatalf("PageItemSummaries after supersede: %v", err)
	}
	if len(summaries) != 3 || summaries[2].Status != ItemStatusSuperseded {
		t.Fatalf("summaries after supersede = %+v, want c still present and superseded", summaries)
	}
}

func TestItemValidationAndNotFound(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t, t.TempDir(), fixedClock(testTime))

	invalid := []Item{
		{ID: "", Kind: ItemKindTask, Status: ItemStatusProposed, Payload: `{}`},
		{ID: "item-1", Kind: "note", Status: ItemStatusProposed, Payload: `{}`},
		{ID: "item-1", Kind: ItemKindTask, Status: "done", Payload: `{}`},
		{ID: "item-1", Kind: ItemKindTask, Status: ItemStatusProposed, Payload: `not-json`},
	}
	for _, item := range invalid {
		if err := store.UpsertItem(ctx, item); err == nil {
			t.Fatalf("UpsertItem accepted invalid item %+v", item)
		}
	}
	if count := countRows(t, store.db, "items"); count != 0 {
		t.Fatalf("item rows = %d, want 0", count)
	}

	if _, err := store.Item(ctx, "missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Item(missing) error = %v, want ErrNotFound", err)
	}
	if err := store.SetItemStatus(ctx, "missing", ItemStatusWritten); !errors.Is(err, ErrNotFound) {
		t.Fatalf("SetItemStatus(missing) error = %v, want ErrNotFound", err)
	}
	if err := store.SetItemStatus(ctx, "item-1", "done"); err == nil {
		t.Fatal("SetItemStatus accepted an invalid status")
	}
	if err := store.SetItemOPCTaskID(ctx, "missing", "opc-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("SetItemOPCTaskID(missing) error = %v, want ErrNotFound", err)
	}
	if err := store.SetItemCalDAVUID(ctx, "missing", "uid-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("SetItemCalDAVUID(missing) error = %v, want ErrNotFound", err)
	}
}

func TestItemRefs(t *testing.T) {
	ctx := context.Background()
	now := testTime
	store := openTestStore(t, t.TempDir(), func() time.Time { return now })

	if err := store.UpsertItem(ctx, testItem("item-1")); err != nil {
		t.Fatalf("UpsertItem: %v", err)
	}
	now = now.Add(time.Minute)
	if err := store.SetItemStatus(ctx, "item-1", ItemStatusWritten); err != nil {
		t.Fatalf("SetItemStatus: %v", err)
	}
	if err := store.SetItemOPCTaskID(ctx, "item-1", "opc-task-1"); err != nil {
		t.Fatalf("SetItemOPCTaskID: %v", err)
	}
	if err := store.SetItemCalDAVUID(ctx, "item-1", "caldav-uid-1"); err != nil {
		t.Fatalf("SetItemCalDAVUID: %v", err)
	}

	item, err := store.Item(ctx, "item-1")
	if err != nil {
		t.Fatalf("Item: %v", err)
	}
	if item.Status != ItemStatusWritten || item.OPCTaskID != "opc-task-1" || item.CalDAVUID != "caldav-uid-1" {
		t.Fatalf("item refs = %+v, want the written task and CalDAV IDs", item)
	}
	if !item.UpdatedAt.Equal(now) {
		t.Fatalf("updated_at = %v, want %v", item.UpdatedAt, now)
	}
}

func itemIDs(items []Item) []string {
	ids := make([]string, len(items))
	for i, item := range items {
		ids[i] = item.ID
	}
	return ids
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
