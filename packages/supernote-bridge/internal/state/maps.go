package state

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// TaskMap connects an OPC To-Do task to its Fastmail VTODO.
type TaskMap struct {
	OPCTaskID string
	CalDAVUID string
	Href      string
	ETag      string
	// LastStatus is the OPC task status last seen by the sync.
	LastStatus string
	// OPCUpdateTime is the OPC task update time last seen by the sync. Its
	// format is opaque to the store.
	OPCUpdateTime string
	SyncedAt      time.Time
}

// EventMap connects an extracted event item to the CalDAV object written for
// it.
type EventMap struct {
	ItemID    string
	CalDAVUID string
	Href      string
	ETag      string
	SyncedAt  time.Time
}

// TaskMapByOPC returns the mapping for an OPC task ID. A missing mapping wraps
// ErrNotFound.
func (d *data) TaskMapByOPC(ctx context.Context, opcTaskID string) (TaskMap, error) {
	mapping, err := scanTaskMap(d.q.QueryRowContext(ctx,
		`SELECT opc_task_id, caldav_uid, href, etag, last_status, opc_update_time, synced_at
		 FROM task_map WHERE opc_task_id = ?`, opcTaskID))
	if errors.Is(err, sql.ErrNoRows) {
		return TaskMap{}, fmt.Errorf("task map for OPC task %q: %w", opcTaskID, ErrNotFound)
	}
	if err != nil {
		return TaskMap{}, fmt.Errorf("read task map for OPC task %q: %w", opcTaskID, err)
	}
	return mapping, nil
}

// TaskMapByUID returns the mapping for a CalDAV UID. A missing mapping wraps
// ErrNotFound.
func (d *data) TaskMapByUID(ctx context.Context, uid string) (TaskMap, error) {
	mapping, err := scanTaskMap(d.q.QueryRowContext(ctx,
		`SELECT opc_task_id, caldav_uid, href, etag, last_status, opc_update_time, synced_at
		 FROM task_map WHERE caldav_uid = ?`, uid))
	if errors.Is(err, sql.ErrNoRows) {
		return TaskMap{}, fmt.Errorf("task map for CalDAV UID %q: %w", uid, ErrNotFound)
	}
	if err != nil {
		return TaskMap{}, fmt.Errorf("read task map for CalDAV UID %q: %w", uid, err)
	}
	return mapping, nil
}

// UpsertTaskMap inserts a mapping or replaces the mapping for the same OPC task
// ID. Reusing a CalDAV UID already mapped to another task is an error. A zero
// SyncedAt uses the store clock.
func (d *data) UpsertTaskMap(ctx context.Context, mapping TaskMap) error {
	if mapping.OPCTaskID == "" {
		return errors.New("task map OPC task id is empty")
	}
	if mapping.CalDAVUID == "" {
		return errors.New("task map CalDAV UID is empty")
	}
	syncedAt := mapping.SyncedAt
	if syncedAt.IsZero() {
		syncedAt = d.now()
	}
	_, err := d.q.ExecContext(ctx,
		`INSERT INTO task_map (
			opc_task_id, caldav_uid, href, etag, last_status, opc_update_time, synced_at
		) VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(opc_task_id) DO UPDATE SET
			caldav_uid = excluded.caldav_uid,
			href = excluded.href,
			etag = excluded.etag,
			last_status = excluded.last_status,
			opc_update_time = excluded.opc_update_time,
			synced_at = excluded.synced_at`,
		mapping.OPCTaskID, mapping.CalDAVUID, mapping.Href, mapping.ETag,
		mapping.LastStatus, mapping.OPCUpdateTime, formatTime(syncedAt))
	if err != nil {
		return fmt.Errorf("upsert task map for OPC task %q: %w", mapping.OPCTaskID, err)
	}
	return nil
}

// ListTaskMaps returns every OPC task mapping ordered by OPC task ID.
func (d *data) ListTaskMaps(ctx context.Context) ([]TaskMap, error) {
	rows, err := d.q.QueryContext(ctx,
		`SELECT opc_task_id, caldav_uid, href, etag, last_status, opc_update_time, synced_at
		 FROM task_map ORDER BY opc_task_id`)
	if err != nil {
		return nil, fmt.Errorf("list task maps: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var mappings []TaskMap
	for rows.Next() {
		mapping, err := scanTaskMap(rows)
		if err != nil {
			return nil, fmt.Errorf("list task maps: %w", err)
		}
		mappings = append(mappings, mapping)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list task maps: %w", err)
	}
	return mappings, nil
}

// DeleteTaskMap removes a mapping by OPC task ID. Deleting a missing mapping is
// not an error, so the method is safe to call repeatedly.
func (d *data) DeleteTaskMap(ctx context.Context, opcTaskID string) error {
	if _, err := d.q.ExecContext(ctx, `DELETE FROM task_map WHERE opc_task_id = ?`, opcTaskID); err != nil {
		return fmt.Errorf("delete task map for OPC task %q: %w", opcTaskID, err)
	}
	return nil
}

func scanTaskMap(row rowScanner) (TaskMap, error) {
	var mapping TaskMap
	var syncedAt string
	err := row.Scan(
		&mapping.OPCTaskID, &mapping.CalDAVUID, &mapping.Href, &mapping.ETag,
		&mapping.LastStatus, &mapping.OPCUpdateTime, &syncedAt,
	)
	if err != nil {
		return TaskMap{}, err
	}
	if mapping.SyncedAt, err = parseTime("task map synced_at", syncedAt); err != nil {
		return TaskMap{}, err
	}
	return mapping, nil
}

// EventMapByItem returns the mapping for an item. A missing mapping wraps
// ErrNotFound.
func (d *data) EventMapByItem(ctx context.Context, itemID string) (EventMap, error) {
	mapping, err := scanEventMap(d.q.QueryRowContext(ctx,
		`SELECT item_id, caldav_uid, href, etag, synced_at
		 FROM event_map WHERE item_id = ?`, itemID))
	if errors.Is(err, sql.ErrNoRows) {
		return EventMap{}, fmt.Errorf("event map for item %q: %w", itemID, ErrNotFound)
	}
	if err != nil {
		return EventMap{}, fmt.Errorf("read event map for item %q: %w", itemID, err)
	}
	return mapping, nil
}

// UpsertEventMap inserts a mapping or replaces the mapping for the same item
// ID. Reusing a CalDAV UID already mapped to another item is an error. A zero
// SyncedAt uses the store clock.
func (d *data) UpsertEventMap(ctx context.Context, mapping EventMap) error {
	if mapping.ItemID == "" {
		return errors.New("event map item id is empty")
	}
	if mapping.CalDAVUID == "" {
		return errors.New("event map CalDAV UID is empty")
	}
	syncedAt := mapping.SyncedAt
	if syncedAt.IsZero() {
		syncedAt = d.now()
	}
	_, err := d.q.ExecContext(ctx,
		`INSERT INTO event_map (item_id, caldav_uid, href, etag, synced_at)
		 VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT(item_id) DO UPDATE SET
			caldav_uid = excluded.caldav_uid,
			href = excluded.href,
			etag = excluded.etag,
			synced_at = excluded.synced_at`,
		mapping.ItemID, mapping.CalDAVUID, mapping.Href, mapping.ETag, formatTime(syncedAt))
	if err != nil {
		return fmt.Errorf("upsert event map for item %q: %w", mapping.ItemID, err)
	}
	return nil
}

// ListEventMaps returns every event mapping ordered by item ID.
func (d *data) ListEventMaps(ctx context.Context) ([]EventMap, error) {
	rows, err := d.q.QueryContext(ctx,
		`SELECT item_id, caldav_uid, href, etag, synced_at FROM event_map ORDER BY item_id`)
	if err != nil {
		return nil, fmt.Errorf("list event maps: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var mappings []EventMap
	for rows.Next() {
		mapping, err := scanEventMap(rows)
		if err != nil {
			return nil, fmt.Errorf("list event maps: %w", err)
		}
		mappings = append(mappings, mapping)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list event maps: %w", err)
	}
	return mappings, nil
}

// DeleteEventMap removes a mapping by item ID. Deleting a missing mapping is
// not an error, so the method is safe to call repeatedly.
func (d *data) DeleteEventMap(ctx context.Context, itemID string) error {
	if _, err := d.q.ExecContext(ctx, `DELETE FROM event_map WHERE item_id = ?`, itemID); err != nil {
		return fmt.Errorf("delete event map for item %q: %w", itemID, err)
	}
	return nil
}

func scanEventMap(row rowScanner) (EventMap, error) {
	var mapping EventMap
	var syncedAt string
	err := row.Scan(&mapping.ItemID, &mapping.CalDAVUID, &mapping.Href, &mapping.ETag, &syncedAt)
	if err != nil {
		return EventMap{}, err
	}
	if mapping.SyncedAt, err = parseTime("event map synced_at", syncedAt); err != nil {
		return EventMap{}, err
	}
	return mapping, nil
}
