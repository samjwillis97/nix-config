package state

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestTaskMapLifecycle(t *testing.T) {
	ctx := context.Background()
	now := testTime
	store := openTestStore(t, t.TempDir(), func() time.Time { return now })

	mapping := TaskMap{
		OPCTaskID:     "opc-1",
		CalDAVUID:     "uid-1",
		Href:          "href-1",
		ETag:          "etag-1",
		LastStatus:    "open",
		OPCUpdateTime: "update-1",
	}
	if err := store.UpsertTaskMap(ctx, mapping); err != nil {
		t.Fatalf("UpsertTaskMap: %v", err)
	}

	byOPC, err := store.TaskMapByOPC(ctx, "opc-1")
	if err != nil {
		t.Fatalf("TaskMapByOPC: %v", err)
	}
	if byOPC.CalDAVUID != "uid-1" || byOPC.Href != "href-1" || byOPC.ETag != "etag-1" ||
		byOPC.LastStatus != "open" || byOPC.OPCUpdateTime != "update-1" {
		t.Fatalf("task map by OPC = %+v, want the stored values", byOPC)
	}
	if !byOPC.SyncedAt.Equal(testTime) {
		t.Fatalf("synced_at = %v, want %v", byOPC.SyncedAt, testTime)
	}
	byUID, err := store.TaskMapByUID(ctx, "uid-1")
	if err != nil {
		t.Fatalf("TaskMapByUID: %v", err)
	}
	if byUID.OPCTaskID != "opc-1" {
		t.Fatalf("task map by UID = %+v, want OPC task opc-1", byUID)
	}

	now = now.Add(time.Hour)
	mapping.CalDAVUID = "uid-2"
	mapping.Href = "href-2"
	mapping.ETag = "etag-2"
	mapping.LastStatus = "completed"
	if err := store.UpsertTaskMap(ctx, mapping); err != nil {
		t.Fatalf("second UpsertTaskMap: %v", err)
	}
	updated, err := store.TaskMapByOPC(ctx, "opc-1")
	if err != nil {
		t.Fatalf("TaskMapByOPC after update: %v", err)
	}
	if updated.CalDAVUID != "uid-2" || updated.Href != "href-2" ||
		updated.ETag != "etag-2" || updated.LastStatus != "completed" {
		t.Fatalf("updated task map = %+v, want the second values", updated)
	}
	if !updated.SyncedAt.Equal(now) {
		t.Fatalf("updated synced_at = %v, want %v", updated.SyncedAt, now)
	}
	if _, err := store.TaskMapByUID(ctx, "uid-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("TaskMapByUID(old) error = %v, want ErrNotFound", err)
	}
	if count := countRows(t, store.db, "task_map"); count != 1 {
		t.Fatalf("task_map rows = %d, want 1", count)
	}

	if err := store.UpsertTaskMap(ctx, TaskMap{OPCTaskID: "opc-2", CalDAVUID: "uid-3"}); err != nil {
		t.Fatalf("UpsertTaskMap opc-2: %v", err)
	}
	mappings, err := store.ListTaskMaps(ctx)
	if err != nil {
		t.Fatalf("ListTaskMaps: %v", err)
	}
	if len(mappings) != 2 || mappings[0].OPCTaskID != "opc-1" || mappings[1].OPCTaskID != "opc-2" {
		t.Fatalf("ListTaskMaps = %+v, want opc-1 then opc-2", mappings)
	}

	if err := store.DeleteTaskMap(ctx, "opc-1"); err != nil {
		t.Fatalf("DeleteTaskMap: %v", err)
	}
	if err := store.DeleteTaskMap(ctx, "opc-1"); err != nil {
		t.Fatalf("second DeleteTaskMap: %v", err)
	}
	if _, err := store.TaskMapByOPC(ctx, "opc-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("TaskMapByOPC after delete error = %v, want ErrNotFound", err)
	}
	if err := store.DeleteTaskMap(ctx, "missing"); err != nil {
		t.Fatalf("DeleteTaskMap(missing): %v", err)
	}
}

func TestTaskMapUniqueCalDAVUID(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t, t.TempDir(), fixedClock(testTime))

	if err := store.UpsertTaskMap(ctx, TaskMap{OPCTaskID: "opc-1", CalDAVUID: "uid-shared"}); err != nil {
		t.Fatalf("UpsertTaskMap opc-1: %v", err)
	}
	if err := store.UpsertTaskMap(ctx, TaskMap{OPCTaskID: "opc-2", CalDAVUID: "uid-other"}); err != nil {
		t.Fatalf("UpsertTaskMap opc-2: %v", err)
	}

	err := store.UpsertTaskMap(ctx, TaskMap{OPCTaskID: "opc-2", CalDAVUID: "uid-shared"})
	if err == nil {
		t.Fatal("UpsertTaskMap accepted a duplicate CalDAV UID")
	}
	if !strings.Contains(strings.ToLower(err.Error()), "caldav_uid") {
		t.Fatalf("duplicate UID error = %v, want it to name caldav_uid", err)
	}
	unchanged, err := store.TaskMapByOPC(ctx, "opc-2")
	if err != nil {
		t.Fatalf("TaskMapByOPC opc-2: %v", err)
	}
	if unchanged.CalDAVUID != "uid-other" {
		t.Fatalf("opc-2 CalDAV UID = %q, want uid-other after the failed write", unchanged.CalDAVUID)
	}

	err = store.UpsertTaskMap(ctx, TaskMap{OPCTaskID: "opc-3", CalDAVUID: "uid-shared"})
	if err == nil {
		t.Fatal("UpsertTaskMap accepted a duplicate CalDAV UID for a new task")
	}
	if _, err := store.TaskMapByOPC(ctx, "opc-3"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("TaskMapByOPC opc-3 error = %v, want ErrNotFound", err)
	}

	if err := store.UpsertTaskMap(ctx, TaskMap{OPCTaskID: "opc-1", CalDAVUID: ""}); err == nil {
		t.Fatal("UpsertTaskMap accepted an empty CalDAV UID")
	}
	if err := store.UpsertTaskMap(ctx, TaskMap{OPCTaskID: "", CalDAVUID: "uid-1"}); err == nil {
		t.Fatal("UpsertTaskMap accepted an empty OPC task ID")
	}
}

func TestEventMapLifecycleAndUniqueCalDAVUID(t *testing.T) {
	ctx := context.Background()
	now := testTime
	store := openTestStore(t, t.TempDir(), func() time.Time { return now })

	mapping := EventMap{ItemID: "item-1", CalDAVUID: "uid-1", Href: "href-1", ETag: "etag-1"}
	if err := store.UpsertEventMap(ctx, mapping); err != nil {
		t.Fatalf("UpsertEventMap: %v", err)
	}
	byItem, err := store.EventMapByItem(ctx, "item-1")
	if err != nil {
		t.Fatalf("EventMapByItem: %v", err)
	}
	if byItem.CalDAVUID != "uid-1" || byItem.Href != "href-1" || byItem.ETag != "etag-1" {
		t.Fatalf("event map = %+v, want the stored values", byItem)
	}
	if !byItem.SyncedAt.Equal(testTime) {
		t.Fatalf("synced_at = %v, want %v", byItem.SyncedAt, testTime)
	}

	now = now.Add(time.Hour)
	mapping.CalDAVUID = "uid-2"
	mapping.ETag = "etag-2"
	if err := store.UpsertEventMap(ctx, mapping); err != nil {
		t.Fatalf("second UpsertEventMap: %v", err)
	}
	updated, err := store.EventMapByItem(ctx, "item-1")
	if err != nil {
		t.Fatalf("EventMapByItem after update: %v", err)
	}
	if updated.CalDAVUID != "uid-2" || updated.ETag != "etag-2" {
		t.Fatalf("updated event map = %+v, want the second values", updated)
	}
	if count := countRows(t, store.db, "event_map"); count != 1 {
		t.Fatalf("event_map rows = %d, want 1", count)
	}

	if err := store.UpsertEventMap(ctx, EventMap{ItemID: "item-2", CalDAVUID: "uid-3"}); err != nil {
		t.Fatalf("UpsertEventMap item-2: %v", err)
	}
	err = store.UpsertEventMap(ctx, EventMap{ItemID: "item-2", CalDAVUID: "uid-2"})
	if err == nil {
		t.Fatal("UpsertEventMap accepted a duplicate CalDAV UID")
	}
	if !strings.Contains(strings.ToLower(err.Error()), "caldav_uid") {
		t.Fatalf("duplicate UID error = %v, want it to name caldav_uid", err)
	}
	unchanged, err := store.EventMapByItem(ctx, "item-2")
	if err != nil {
		t.Fatalf("EventMapByItem item-2: %v", err)
	}
	if unchanged.CalDAVUID != "uid-3" {
		t.Fatalf("item-2 CalDAV UID = %q, want uid-3 after the failed write", unchanged.CalDAVUID)
	}

	mappings, err := store.ListEventMaps(ctx)
	if err != nil {
		t.Fatalf("ListEventMaps: %v", err)
	}
	if len(mappings) != 2 || mappings[0].ItemID != "item-1" || mappings[1].ItemID != "item-2" {
		t.Fatalf("ListEventMaps = %+v, want item-1 then item-2", mappings)
	}

	if err := store.DeleteEventMap(ctx, "item-1"); err != nil {
		t.Fatalf("DeleteEventMap: %v", err)
	}
	if err := store.DeleteEventMap(ctx, "item-1"); err != nil {
		t.Fatalf("second DeleteEventMap: %v", err)
	}
	if _, err := store.EventMapByItem(ctx, "item-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("EventMapByItem after delete error = %v, want ErrNotFound", err)
	}
	if err := store.UpsertEventMap(ctx, EventMap{ItemID: "", CalDAVUID: "uid-1"}); err == nil {
		t.Fatal("UpsertEventMap accepted an empty item ID")
	}
	if err := store.UpsertEventMap(ctx, EventMap{ItemID: "item-1", CalDAVUID: ""}); err == nil {
		t.Fatal("UpsertEventMap accepted an empty CalDAV UID")
	}
}
