package pipeline

import (
	"context"
	"testing"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
)

func TestBaselineMarksOldPagesSoOnlyNewOnesReachTheModel(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{
		{ID: "p1", Index: 0, Text: "old note one", Date: "2026-09-01"},
		{ID: "p2", Index: 1, Text: "   \n ", Date: "2026-09-02"},
		{ID: "p3", Index: 2, Text: "old note two", Date: "2026-10-01"},
		{ID: "p4", Index: 3, Text: "buy milk", Date: "2026-12-05"},
	})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t, taskItem("Buy milk", "buy milk", 0.95, nil)), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()

	got, err := p.Baseline(ctx, "file-1", 1)
	if err != nil {
		t.Fatalf("Baseline() error = %v", err)
	}
	if got != (BaselineResult{Marked: 2, Kept: 1, Skipped: 1}) {
		t.Errorf("Baseline() = %+v, want 2 marked, 1 kept, 1 skipped (blank)", got)
	}
	if calls := f.llm.callCount(); calls != 0 {
		t.Errorf("Baseline called the model %d times", calls)
	}
	if created := f.opc.createdTasks(); len(created) != 0 {
		t.Errorf("Baseline created %d tasks", len(created))
	}
	for _, id := range []string{"p1", "p3"} {
		if _, ok := f.pageHash(t, "file-1", id); !ok {
			t.Errorf("page %s has no stored hash", id)
		}
	}
	if _, ok := f.pageHash(t, "file-1", "p4"); ok {
		t.Error("the kept last page was hashed")
	}

	// Running it again changes nothing.
	again, err := p.Baseline(ctx, "file-1", 1)
	if err != nil {
		t.Fatalf("second Baseline() error = %v", err)
	}
	if again.Marked != 0 {
		t.Errorf("second Baseline() marked %d pages, want 0", again.Marked)
	}

	// The next normal run sends only the kept page to the model.
	if err := p.HandleFile(ctx, "file-1", "/NOTE/DAILY.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	if calls := f.llm.callCount(); calls != 1 {
		t.Errorf("model calls after baseline = %d, want 1 (only the kept page)", calls)
	}
	if created := f.opc.createdTasks(); len(created) != 1 {
		t.Errorf("created tasks = %d, want 1", len(created))
	}
}

func TestBaselineKeepsExistingHashes(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{ID: "p1", Index: 0, Text: "current text", Date: "2026-09-01"}})
	if err := f.store.SetPageHash(context.Background(), "file-1", "p1", "older-hash"); err != nil {
		t.Fatal(err)
	}
	f.llm.reply = func(int, string) (string, error) { return replyJSON(t), nil }
	p := f.pipeline(t, nil)

	if _, err := p.Baseline(context.Background(), "file-1", 0); err != nil {
		t.Fatalf("Baseline() error = %v", err)
	}
	if hash, _ := f.pageHash(t, "file-1", "p1"); hash != "older-hash" {
		t.Errorf("hash = %q, want the existing hash left alone so an edited page is still processed", hash)
	}
}

func TestBaselineStoresPageTextSoARereadIsNotAChange(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{ID: "p1", Index: 0, Text: "recent claims review", Date: "2026-09-01"}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t, taskItem("Review", "recentclaims review", 0.9, nil)), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()

	if _, err := p.Baseline(ctx, "file-1", 0); err != nil {
		t.Fatalf("Baseline() error = %v", err)
	}
	f.opc.setPages([]opc.Page{{ID: "p1", Index: 0, Text: "recentclaims review", Date: "2026-09-01"}})
	if err := p.HandleFile(ctx, "file-1", "/NOTE/DAILY.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	if got := f.llm.callCount(); got != 0 {
		t.Errorf("model calls = %d, want 0 for a baselined page that was only read differently", got)
	}
}
