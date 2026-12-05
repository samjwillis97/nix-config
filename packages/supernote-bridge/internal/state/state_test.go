package state

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestStorePersistsCursor(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "state")
	ctx := context.Background()

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}

	cursor, err := store.Cursor(ctx)
	if err != nil {
		t.Fatalf("Cursor: %v", err)
	}
	if cursor != "" {
		t.Fatalf("initial cursor = %q, want empty", cursor)
	}

	if err := store.SetCursor(ctx, "token-1"); err != nil {
		t.Fatalf("SetCursor: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	if _, err := os.Stat(filepath.Join(dir, "state.db")); err != nil {
		t.Fatalf("state.db: %v", err)
	}

	reopened, err := Open(dir)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer func() { _ = reopened.Close() }()

	cursor, err = reopened.Cursor(ctx)
	if err != nil {
		t.Fatalf("Cursor after reopen: %v", err)
	}
	if cursor != "token-1" {
		t.Fatalf("cursor after reopen = %q, want token-1", cursor)
	}

	if err := reopened.SetCursor(ctx, ""); err != nil {
		t.Fatalf("clear cursor: %v", err)
	}
	cursor, err = reopened.Cursor(ctx)
	if err != nil {
		t.Fatalf("Cursor after clear: %v", err)
	}
	if cursor != "" {
		t.Fatalf("cursor after clear = %q, want empty", cursor)
	}
}
