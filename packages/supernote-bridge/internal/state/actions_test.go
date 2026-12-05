package state

import (
	"context"
	"testing"
	"time"
)

func TestRecentActionsNewestFirst(t *testing.T) {
	ctx := context.Background()
	now := testTime
	store := openTestStore(t, t.TempDir(), func() time.Time { return now })

	for _, kind := range []string{"one", "two", "three"} {
		if err := store.LogAction(ctx, kind, "ref-"+kind, "detail-"+kind); err != nil {
			t.Fatalf("LogAction %q: %v", kind, err)
		}
		now = now.Add(time.Minute)
	}

	recent, err := store.RecentActions(ctx, 2)
	if err != nil {
		t.Fatalf("RecentActions(2): %v", err)
	}
	if len(recent) != 2 {
		t.Fatalf("RecentActions(2) count = %d, want 2", len(recent))
	}
	if recent[0].Kind != "three" || recent[1].Kind != "two" {
		t.Fatalf("RecentActions(2) kinds = %q, %q, want three, two", recent[0].Kind, recent[1].Kind)
	}
	if recent[0].ID <= recent[1].ID {
		t.Fatalf("action IDs = %d, %d, want newest first", recent[0].ID, recent[1].ID)
	}
	if !recent[0].At.Equal(testTime.Add(2 * time.Minute)) {
		t.Fatalf("newest action at = %v, want %v", recent[0].At, testTime.Add(2*time.Minute))
	}
	if recent[0].Ref != "ref-three" || recent[0].Detail != "detail-three" {
		t.Fatalf("newest action = %+v, want the ref and detail for three", recent[0])
	}

	all, err := store.RecentActions(ctx, 10)
	if err != nil {
		t.Fatalf("RecentActions(10): %v", err)
	}
	if len(all) != 3 {
		t.Fatalf("RecentActions(10) count = %d, want 3", len(all))
	}
	if all[0].Kind != "three" || all[1].Kind != "two" || all[2].Kind != "one" {
		t.Fatalf("RecentActions(10) kinds = %q, %q, %q, want three, two, one",
			all[0].Kind, all[1].Kind, all[2].Kind)
	}

	none, err := store.RecentActions(ctx, 0)
	if err != nil {
		t.Fatalf("RecentActions(0): %v", err)
	}
	if len(none) != 0 {
		t.Fatalf("RecentActions(0) count = %d, want 0", len(none))
	}

	if err := store.LogAction(ctx, "", "ref", "detail"); err == nil {
		t.Fatal("LogAction accepted an empty kind")
	}
	if count := countRows(t, store.db, "actions"); count != 3 {
		t.Fatalf("action rows = %d, want 3", count)
	}
}
