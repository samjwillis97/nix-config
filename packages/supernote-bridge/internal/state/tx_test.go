package state

import (
	"context"
	"errors"
	"testing"
)

func TestTxRollsBackAllWrites(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t, t.TempDir(), fixedClock(testTime))
	boom := errors.New("boom")

	err := store.Tx(ctx, func(tx *Tx) error {
		if err := tx.SetCursor(ctx, "cursor-1"); err != nil {
			return err
		}
		if err := tx.SetPageHash(ctx, "file-1", "page-1", "hash-1"); err != nil {
			return err
		}
		if err := tx.UpsertItem(ctx, testItem("item-1")); err != nil {
			return err
		}
		if err := tx.UpsertTaskMap(ctx, TaskMap{OPCTaskID: "opc-1", CalDAVUID: "uid-1"}); err != nil {
			return err
		}
		if err := tx.UpsertEventMap(ctx, EventMap{ItemID: "item-1", CalDAVUID: "uid-2"}); err != nil {
			return err
		}
		if err := tx.LogAction(ctx, "write", "item-1", "detail"); err != nil {
			return err
		}
		return boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("Tx error = %v, want boom", err)
	}

	cursor, err := store.Cursor(ctx)
	if err != nil {
		t.Fatalf("Cursor: %v", err)
	}
	if cursor != "" {
		t.Fatalf("cursor after rollback = %q, want empty", cursor)
	}
	hash, ok, err := store.PageHash(ctx, "file-1", "page-1")
	if err != nil {
		t.Fatalf("PageHash: %v", err)
	}
	if ok || hash != "" {
		t.Fatalf("page hash after rollback = %q, %v, want empty, false", hash, ok)
	}
	if _, err := store.Item(ctx, "item-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Item after rollback error = %v, want ErrNotFound", err)
	}
	if _, err := store.TaskMapByOPC(ctx, "opc-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("TaskMapByOPC after rollback error = %v, want ErrNotFound", err)
	}
	if _, err := store.EventMapByItem(ctx, "item-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("EventMapByItem after rollback error = %v, want ErrNotFound", err)
	}
	actions, err := store.RecentActions(ctx, 10)
	if err != nil {
		t.Fatalf("RecentActions: %v", err)
	}
	if len(actions) != 0 {
		t.Fatalf("actions after rollback = %d, want 0", len(actions))
	}
}

func TestTxCommitsAllWrites(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t, t.TempDir(), fixedClock(testTime))

	err := store.Tx(ctx, func(tx *Tx) error {
		if err := tx.SetCursor(ctx, "cursor-1"); err != nil {
			return err
		}
		if err := tx.SetPageHash(ctx, "file-1", "page-1", "hash-1"); err != nil {
			return err
		}
		if err := tx.UpsertItem(ctx, testItem("item-1")); err != nil {
			return err
		}
		if err := tx.UpsertTaskMap(ctx, TaskMap{OPCTaskID: "opc-1", CalDAVUID: "uid-1"}); err != nil {
			return err
		}
		if err := tx.UpsertEventMap(ctx, EventMap{ItemID: "item-1", CalDAVUID: "uid-2"}); err != nil {
			return err
		}
		return tx.LogAction(ctx, "write", "item-1", "detail")
	})
	if err != nil {
		t.Fatalf("Tx: %v", err)
	}

	cursor, err := store.Cursor(ctx)
	if err != nil {
		t.Fatalf("Cursor: %v", err)
	}
	if cursor != "cursor-1" {
		t.Fatalf("cursor = %q, want cursor-1", cursor)
	}
	hash, ok, err := store.PageHash(ctx, "file-1", "page-1")
	if err != nil {
		t.Fatalf("PageHash: %v", err)
	}
	if !ok || hash != "hash-1" {
		t.Fatalf("page hash = %q, %v, want hash-1, true", hash, ok)
	}
	if _, err := store.Item(ctx, "item-1"); err != nil {
		t.Fatalf("Item: %v", err)
	}
	if _, err := store.TaskMapByOPC(ctx, "opc-1"); err != nil {
		t.Fatalf("TaskMapByOPC: %v", err)
	}
	if _, err := store.EventMapByItem(ctx, "item-1"); err != nil {
		t.Fatalf("EventMapByItem: %v", err)
	}
	actions, err := store.RecentActions(ctx, 10)
	if err != nil {
		t.Fatalf("RecentActions: %v", err)
	}
	if len(actions) != 1 || actions[0].Kind != "write" {
		t.Fatalf("actions = %+v, want one write action", actions)
	}
}

func TestTxRejectsNilCallback(t *testing.T) {
	store := openTestStore(t, t.TempDir(), fixedClock(testTime))
	if err := store.Tx(context.Background(), nil); err == nil {
		t.Fatal("Tx(nil) succeeded, want an error")
	}
}
