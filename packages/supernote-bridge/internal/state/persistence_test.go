package state

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestStorePersistsAcrossReopen(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	now := testTime

	store, err := open(dir, func() time.Time { return now })
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if err := store.SetCursor(ctx, "cursor-1"); err != nil {
		t.Fatalf("SetCursor: %v", err)
	}
	if err := store.SetPageHash(ctx, "file-1", "page-1", "hash-1"); err != nil {
		t.Fatalf("SetPageHash: %v", err)
	}
	if err := store.UpsertItem(ctx, testItem("item-1")); err != nil {
		t.Fatalf("UpsertItem: %v", err)
	}
	if err := store.UpsertTaskMap(ctx, TaskMap{
		OPCTaskID: "opc-1", CalDAVUID: "uid-1", Href: "href-1", ETag: "etag-1",
		LastStatus: "open", OPCUpdateTime: "update-1",
	}); err != nil {
		t.Fatalf("UpsertTaskMap: %v", err)
	}
	if err := store.UpsertEventMap(ctx, EventMap{
		ItemID: "item-1", CalDAVUID: "uid-2", Href: "href-2", ETag: "etag-2",
	}); err != nil {
		t.Fatalf("UpsertEventMap: %v", err)
	}
	if err := store.LogAction(ctx, "write", "item-1", "detail-1"); err != nil {
		t.Fatalf("LogAction: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	reopened, err := open(dir, func() time.Time { return now.Add(time.Hour) })
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer func() { _ = reopened.Close() }()

	cursor, err := reopened.Cursor(ctx)
	if err != nil {
		t.Fatalf("Cursor: %v", err)
	}
	if cursor != "cursor-1" {
		t.Fatalf("cursor = %q, want cursor-1", cursor)
	}
	hash, ok, err := reopened.PageHash(ctx, "file-1", "page-1")
	if err != nil {
		t.Fatalf("PageHash: %v", err)
	}
	if !ok || hash != "hash-1" {
		t.Fatalf("page hash = %q, %v, want hash-1, true", hash, ok)
	}
	item, err := reopened.Item(ctx, "item-1")
	if err != nil {
		t.Fatalf("Item: %v", err)
	}
	if item.Text != "text item-1" || !item.CreatedAt.Equal(testTime) {
		t.Fatalf("item after reopen = %+v, want the stored item", item)
	}
	taskMap, err := reopened.TaskMapByOPC(ctx, "opc-1")
	if err != nil {
		t.Fatalf("TaskMapByOPC: %v", err)
	}
	if taskMap.CalDAVUID != "uid-1" || taskMap.LastStatus != "open" ||
		taskMap.OPCUpdateTime != "update-1" || !taskMap.SyncedAt.Equal(testTime) {
		t.Fatalf("task map after reopen = %+v, want the stored mapping", taskMap)
	}
	eventMap, err := reopened.EventMapByItem(ctx, "item-1")
	if err != nil {
		t.Fatalf("EventMapByItem: %v", err)
	}
	if eventMap.CalDAVUID != "uid-2" || eventMap.ETag != "etag-2" {
		t.Fatalf("event map after reopen = %+v, want the stored mapping", eventMap)
	}
	actions, err := reopened.RecentActions(ctx, 10)
	if err != nil {
		t.Fatalf("RecentActions: %v", err)
	}
	if len(actions) != 1 || actions[0].Kind != "write" || !actions[0].At.Equal(testTime) {
		t.Fatalf("actions after reopen = %+v, want the stored action", actions)
	}
}

func TestConnectionUsesWALAndBusyTimeout(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t, t.TempDir(), fixedClock(testTime))

	var mode string
	if err := store.db.QueryRowContext(ctx, `PRAGMA journal_mode`).Scan(&mode); err != nil {
		t.Fatalf("read journal_mode: %v", err)
	}
	if !strings.EqualFold(mode, "wal") {
		t.Fatalf("journal_mode = %q, want wal", mode)
	}

	var timeout int
	if err := store.db.QueryRowContext(ctx, `PRAGMA busy_timeout`).Scan(&timeout); err != nil {
		t.Fatalf("read busy_timeout: %v", err)
	}
	if timeout != 5000 {
		t.Fatalf("busy_timeout = %d, want 5000", timeout)
	}
}
