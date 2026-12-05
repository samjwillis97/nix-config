package state

import (
	"context"
	"testing"
	"time"
)

func TestSetPageHashUpdatesInPlace(t *testing.T) {
	ctx := context.Background()
	now := testTime
	store := openTestStore(t, t.TempDir(), func() time.Time { return now })

	hash, ok, err := store.PageHash(ctx, "file-1", "page-1")
	if err != nil {
		t.Fatalf("PageHash before write: %v", err)
	}
	if ok || hash != "" {
		t.Fatalf("PageHash before write = %q, %v, want empty, false", hash, ok)
	}

	if err := store.SetPageHash(ctx, "file-1", "page-1", "hash-1"); err != nil {
		t.Fatalf("SetPageHash: %v", err)
	}
	now = now.Add(time.Hour)
	if err := store.SetPageHash(ctx, "file-1", "page-1", "hash-2"); err != nil {
		t.Fatalf("second SetPageHash: %v", err)
	}

	hash, ok, err = store.PageHash(ctx, "file-1", "page-1")
	if err != nil {
		t.Fatalf("PageHash: %v", err)
	}
	if !ok || hash != "hash-2" {
		t.Fatalf("PageHash = %q, %v, want hash-2, true", hash, ok)
	}
	if count := countRows(t, store.db, "pages"); count != 1 {
		t.Fatalf("page rows = %d, want 1", count)
	}

	if err := store.SetPageHash(ctx, "", "page-1", "hash-1"); err == nil {
		t.Fatal("SetPageHash accepted an empty file ID")
	}
	if err := store.SetPageHash(ctx, "file-1", "page-1", ""); err == nil {
		t.Fatal("SetPageHash accepted an empty hash")
	}
}

func TestPageTextRoundTripsAndNeedsARow(t *testing.T) {
	store := openTestStore(t, t.TempDir(), func() time.Time { return testTime })
	ctx := context.Background()

	if text, err := store.PageText(ctx, "file-1", "page-1"); err != nil || text != "" {
		t.Fatalf("PageText without a row = %q, %v, want empty", text, err)
	}
	if err := store.SetPageText(ctx, "file-1", "page-1", "ignored"); err != nil {
		t.Fatalf("SetPageText without a row: %v", err)
	}
	if text, _ := store.PageText(ctx, "file-1", "page-1"); text != "" {
		t.Fatalf("SetPageText created text without a row: %q", text)
	}

	if err := store.SetPageHash(ctx, "file-1", "page-1", "hash-1"); err != nil {
		t.Fatal(err)
	}
	if err := store.SetPageText(ctx, "file-1", "page-1", "call vet\nthursday"); err != nil {
		t.Fatal(err)
	}
	if text, err := store.PageText(ctx, "file-1", "page-1"); err != nil || text != "call vet\nthursday" {
		t.Fatalf("PageText = %q, %v", text, err)
	}
	// Writing a new hash keeps the stored text until it is replaced.
	if err := store.SetPageHash(ctx, "file-1", "page-1", "hash-2"); err != nil {
		t.Fatal(err)
	}
	if text, _ := store.PageText(ctx, "file-1", "page-1"); text != "call vet\nthursday" {
		t.Fatalf("text after a new hash = %q", text)
	}
}
