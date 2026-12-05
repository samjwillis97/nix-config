package state

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// PageHash returns the hash of the text last processed for a page. ok is false
// when the page has not been processed.
func (d *data) PageHash(ctx context.Context, fileID, pageID string) (hash string, ok bool, err error) {
	err = d.q.QueryRowContext(ctx,
		`SELECT hash FROM pages WHERE file_id = ? AND page_id = ?`, fileID, pageID).Scan(&hash)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("read page hash for %s/%s: %w", fileID, pageID, err)
	}
	return hash, true, nil
}

// SetPageHash records the hash of a page's text. Page rows are intentionally
// never deleted: each row is small, a page that disappears and later returns
// with the same ID and text is correctly skipped, and changed text has a
// different hash.
func (d *data) SetPageHash(ctx context.Context, fileID, pageID, hash string) error {
	if fileID == "" || pageID == "" {
		return errors.New("page file id and page id are required")
	}
	if hash == "" {
		return errors.New("page hash is empty")
	}
	_, err := d.q.ExecContext(ctx,
		`INSERT INTO pages (file_id, page_id, hash, updated_at) VALUES (?, ?, ?, ?)
		 ON CONFLICT(file_id, page_id) DO UPDATE SET hash = excluded.hash, updated_at = excluded.updated_at`,
		fileID, pageID, hash, formatTime(d.now()))
	if err != nil {
		return fmt.Errorf("write page hash for %s/%s: %w", fileID, pageID, err)
	}
	return nil
}
