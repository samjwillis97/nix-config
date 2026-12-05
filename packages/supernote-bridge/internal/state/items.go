package state

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// Item kinds and statuses. These are plain strings so callers can pass values
// decoded from a model response without converting types.
const (
	ItemKindTask  = "task"
	ItemKindEvent = "event"

	ItemStatusProposed   = "proposed"
	ItemStatusWritten    = "written"
	ItemStatusSuperseded = "superseded"
)

// Item is one task or event extracted from a page.
type Item struct {
	ID         string
	FileID     string
	PageID     string
	Kind       string
	Text       string
	Quote      string
	Confidence float64
	// Payload is the JSON text of the full extracted item.
	Payload   string
	Status    string
	OPCTaskID string
	CalDAVUID string
	CreatedAt time.Time
	UpdatedAt time.Time
}

// ItemSummary is the compact form of an item shown to the extraction model as
// something already extracted from a page.
type ItemSummary struct {
	ID     string
	Kind   string
	Text   string
	Quote  string
	Status string
}

func validItemKind(kind string) bool {
	return kind == ItemKindTask || kind == ItemKindEvent
}

func validItemStatus(status string) bool {
	switch status {
	case ItemStatusProposed, ItemStatusWritten, ItemStatusSuperseded:
		return true
	default:
		return false
	}
}

func validateItem(item Item) error {
	if item.ID == "" {
		return errors.New("item id is empty")
	}
	if !validItemKind(item.Kind) {
		return fmt.Errorf("item %q has invalid kind %q", item.ID, item.Kind)
	}
	if !validItemStatus(item.Status) {
		return fmt.Errorf("item %q has invalid status %q", item.ID, item.Status)
	}
	if !json.Valid([]byte(item.Payload)) {
		return fmt.Errorf("item %q payload is not valid JSON", item.ID)
	}
	return nil
}

// UpsertItem inserts an item or replaces the fields of the item with the same
// ID. created_at is kept from the existing row on update; updated_at always
// comes from the store's clock.
func (d *data) UpsertItem(ctx context.Context, item Item) error {
	if err := validateItem(item); err != nil {
		return err
	}
	now := d.now()
	createdAt := item.CreatedAt
	if createdAt.IsZero() {
		createdAt = now
	}
	_, err := d.q.ExecContext(ctx,
		`INSERT INTO items (
			id, file_id, page_id, kind, text, quote, confidence, payload, status,
			opc_task_id, caldav_uid, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			file_id = excluded.file_id,
			page_id = excluded.page_id,
			kind = excluded.kind,
			text = excluded.text,
			quote = excluded.quote,
			confidence = excluded.confidence,
			payload = excluded.payload,
			status = excluded.status,
			opc_task_id = excluded.opc_task_id,
			caldav_uid = excluded.caldav_uid,
			updated_at = excluded.updated_at`,
		item.ID, item.FileID, item.PageID, item.Kind, item.Text, item.Quote,
		item.Confidence, item.Payload, item.Status, item.OPCTaskID,
		item.CalDAVUID, formatTime(createdAt), formatTime(now))
	if err != nil {
		return fmt.Errorf("upsert item %q: %w", item.ID, err)
	}
	return nil
}

// Item returns one item by ID. A missing item wraps ErrNotFound.
func (d *data) Item(ctx context.Context, id string) (Item, error) {
	item, err := scanItem(d.q.QueryRowContext(ctx,
		`SELECT id, file_id, page_id, kind, text, quote, confidence, payload,
			status, opc_task_id, caldav_uid, created_at, updated_at
		 FROM items WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return Item{}, fmt.Errorf("item %q: %w", id, ErrNotFound)
	}
	if err != nil {
		return Item{}, fmt.Errorf("read item %q: %w", id, err)
	}
	return item, nil
}

// ItemsByPage returns every item recorded for a page, ordered by creation time
// and then ID. Superseded items are included so callers can decide whether to
// show them to the extraction model.
func (d *data) ItemsByPage(ctx context.Context, fileID, pageID string) ([]Item, error) {
	items, err := queryItems(ctx, d.q,
		`SELECT id, file_id, page_id, kind, text, quote, confidence, payload,
			status, opc_task_id, caldav_uid, created_at, updated_at
		 FROM items WHERE file_id = ? AND page_id = ? ORDER BY created_at, id`,
		fileID, pageID)
	if err != nil {
		return nil, fmt.Errorf("list items for page %s/%s: %w", fileID, pageID, err)
	}
	return items, nil
}

// ItemsByStatus returns every item with the given status, ordered by creation
// time and then ID.
func (d *data) ItemsByStatus(ctx context.Context, status string) ([]Item, error) {
	if !validItemStatus(status) {
		return nil, fmt.Errorf("invalid item status %q", status)
	}
	items, err := queryItems(ctx, d.q,
		`SELECT id, file_id, page_id, kind, text, quote, confidence, payload,
			status, opc_task_id, caldav_uid, created_at, updated_at
		 FROM items WHERE status = ? ORDER BY created_at, id`, status)
	if err != nil {
		return nil, fmt.Errorf("list %q items: %w", status, err)
	}
	return items, nil
}

// PageItemSummaries returns the compact records for the items already
// extracted from a page, ordered by creation time and then ID.
func (d *data) PageItemSummaries(ctx context.Context, fileID, pageID string) ([]ItemSummary, error) {
	rows, err := d.q.QueryContext(ctx,
		`SELECT id, kind, text, quote, status FROM items
		 WHERE file_id = ? AND page_id = ? ORDER BY created_at, id`, fileID, pageID)
	if err != nil {
		return nil, fmt.Errorf("list item summaries for page %s/%s: %w", fileID, pageID, err)
	}
	defer func() { _ = rows.Close() }()

	var summaries []ItemSummary
	for rows.Next() {
		var summary ItemSummary
		if err := rows.Scan(&summary.ID, &summary.Kind, &summary.Text, &summary.Quote, &summary.Status); err != nil {
			return nil, fmt.Errorf("scan item summary for page %s/%s: %w", fileID, pageID, err)
		}
		summaries = append(summaries, summary)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list item summaries for page %s/%s: %w", fileID, pageID, err)
	}
	return summaries, nil
}

// SetItemStatus updates an item's status. A missing item wraps ErrNotFound.
func (d *data) SetItemStatus(ctx context.Context, id, status string) error {
	if !validItemStatus(status) {
		return fmt.Errorf("invalid item status %q", status)
	}
	return d.updateItem(ctx, id, `UPDATE items SET status = ?, updated_at = ? WHERE id = ?`, status)
}

// SetItemOPCTaskID records the OPC task an item was written to.
func (d *data) SetItemOPCTaskID(ctx context.Context, id, taskID string) error {
	return d.updateItem(ctx, id, `UPDATE items SET opc_task_id = ?, updated_at = ? WHERE id = ?`, taskID)
}

// SetItemCalDAVUID records the CalDAV object an item was written to.
func (d *data) SetItemCalDAVUID(ctx context.Context, id, uid string) error {
	return d.updateItem(ctx, id, `UPDATE items SET caldav_uid = ?, updated_at = ? WHERE id = ?`, uid)
}

func (d *data) updateItem(ctx context.Context, id, statement string, value string) error {
	result, err := d.q.ExecContext(ctx, statement, value, formatTime(d.now()), id)
	if err != nil {
		return fmt.Errorf("update item %q: %w", id, err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("update item %q: %w", id, err)
	}
	if affected == 0 {
		return fmt.Errorf("item %q: %w", id, ErrNotFound)
	}
	return nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanItem(row rowScanner) (Item, error) {
	var item Item
	var createdAt, updatedAt string
	err := row.Scan(
		&item.ID, &item.FileID, &item.PageID, &item.Kind, &item.Text,
		&item.Quote, &item.Confidence, &item.Payload, &item.Status,
		&item.OPCTaskID, &item.CalDAVUID, &createdAt, &updatedAt,
	)
	if err != nil {
		return Item{}, err
	}
	if item.CreatedAt, err = parseTime("item created_at", createdAt); err != nil {
		return Item{}, err
	}
	if item.UpdatedAt, err = parseTime("item updated_at", updatedAt); err != nil {
		return Item{}, err
	}
	return item, nil
}

func queryItems(ctx context.Context, q queryer, statement string, args ...any) ([]Item, error) {
	rows, err := q.QueryContext(ctx, statement, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	var items []Item
	for rows.Next() {
		item, err := scanItem(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}
