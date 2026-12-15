// Package state stores the bridge's sync cursor and processing state in SQLite.
package state

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

const (
	schemaVersion = 6
	cursorKey     = "opc_sync_token"
)

// ErrNotFound reports that a requested state record does not exist.
var ErrNotFound = errors.New("state: not found")

// ErrConflict reports that a state transition is not allowed from the
// record's current status.
var ErrConflict = errors.New("state: conflict")

// Store is the bridge's SQLite-backed state.
type Store struct {
	db *sql.DB
	*data
}

// Tx exposes the state data methods inside a transaction started by Store.Tx.
// A Tx is only valid for the duration of the callback passed to Store.Tx.
type Tx struct {
	*data
}

// queryer is the subset of *sql.DB and *sql.Tx used by the data methods.
type queryer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// data holds the methods shared by Store and Tx.
type data struct {
	q           queryer
	now         func() time.Time
	subscribers []WebhookSubscriber
}

// SetWebhookSubscribers sets the subscribers that receive events and each
// subscriber's event filter; an empty Events list receives every event type. It
// must be called before the store serves writes; the bridge sets it once at
// start.
func (s *Store) SetWebhookSubscribers(subscribers []WebhookSubscriber) {
	s.data.subscribers = append([]WebhookSubscriber(nil), subscribers...)
}

// Open creates the state directory when needed and opens state.db.
func Open(dir string) (*Store, error) {
	return open(dir, time.Now)
}

func open(dir string, now func() time.Time) (*Store, error) {
	if dir == "" {
		return nil, errors.New("state directory is empty")
	}
	if now == nil {
		return nil, errors.New("state clock is nil")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create state directory: %w", err)
	}

	path := filepath.Join(dir, "state.db")
	u := &url.URL{Scheme: "file", Path: path}
	query := u.Query()
	// The webhook handler and the worker share this database. WAL lets a
	// reader proceed during a write, and busy_timeout makes a second writer
	// wait instead of failing immediately.
	query.Add("_pragma", "busy_timeout(5000)")
	query.Add("_pragma", "journal_mode(WAL)")
	u.RawQuery = query.Encode()

	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, fmt.Errorf("open state database: %w", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	store := &Store{db: db, data: &data{q: db, now: now}}
	if err := store.initialize(); err != nil {
		_ = db.Close()
		return nil, err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("secure state database: %w", err)
	}
	return store, nil
}

func (s *Store) initialize() error {
	ctx := context.Background()
	for _, statement := range []string{
		`CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
	} {
		if _, err := s.db.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("initialize state schema: %w", err)
		}
	}

	var version int
	err := s.db.QueryRowContext(ctx, `SELECT version FROM schema_version LIMIT 1`).Scan(&version)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		if _, err := s.db.ExecContext(ctx, `INSERT INTO schema_version (version) VALUES (1)`); err != nil {
			return fmt.Errorf("record state schema version: %w", err)
		}
		version = 1
	case err != nil:
		return fmt.Errorf("read state schema version: %w", err)
	}
	if version > schemaVersion {
		return fmt.Errorf("unsupported state schema version %d (this build expects %d)", version, schemaVersion)
	}
	if version < 1 {
		return fmt.Errorf("unsupported state schema version %d", version)
	}
	return s.migrate(ctx, version)
}

type migration struct {
	version    int
	statements []string
}

var migrations = []migration{
	{
		version: 2,
		statements: []string{
			`CREATE TABLE pages (
				file_id TEXT NOT NULL,
				page_id TEXT NOT NULL,
				hash TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				PRIMARY KEY (file_id, page_id)
			)`,
			`CREATE TABLE items (
				id TEXT PRIMARY KEY,
				file_id TEXT NOT NULL,
				page_id TEXT NOT NULL,
				kind TEXT NOT NULL CHECK (kind IN ('task', 'event')),
				text TEXT NOT NULL,
				quote TEXT NOT NULL DEFAULT '',
				confidence REAL NOT NULL DEFAULT 0,
				payload TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('proposed', 'written', 'superseded')),
				opc_task_id TEXT NOT NULL DEFAULT '',
				caldav_uid TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
			`CREATE INDEX items_page_idx ON items (file_id, page_id)`,
			`CREATE INDEX items_status_idx ON items (status)`,
			`CREATE TABLE task_map (
				opc_task_id TEXT PRIMARY KEY,
				caldav_uid TEXT NOT NULL UNIQUE,
				href TEXT NOT NULL DEFAULT '',
				etag TEXT NOT NULL DEFAULT '',
				last_status TEXT NOT NULL DEFAULT '',
				opc_update_time TEXT NOT NULL DEFAULT '',
				synced_at TEXT NOT NULL
			)`,
			`CREATE TABLE event_map (
				item_id TEXT PRIMARY KEY,
				caldav_uid TEXT NOT NULL UNIQUE,
				href TEXT NOT NULL DEFAULT '',
				etag TEXT NOT NULL DEFAULT '',
				synced_at TEXT NOT NULL
			)`,
			`CREATE TABLE actions (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				at TEXT NOT NULL,
				kind TEXT NOT NULL,
				ref TEXT NOT NULL DEFAULT '',
				detail TEXT NOT NULL DEFAULT ''
			)`,
		},
	},
	{
		version: 3,
		statements: []string{
			// The text last processed for a page, so a later change can be told
			// apart from OCR wobble after the device re-syncs. Rows written
			// before this migration have no text until the next pass fills it.
			`ALTER TABLE pages ADD COLUMN text TEXT NOT NULL DEFAULT ''`,
		},
	},
	{
		version: 4,
		statements: []string{
			// The device plugin's agent loop: reviews awaiting a user decision
			// and page/notebook requests awaiting an agent. Kept in the bridge's
			// existing database so the webhook worker and API share one store.
			`CREATE TABLE reviews (
				id TEXT PRIMARY KEY,
				title TEXT NOT NULL,
				file_path TEXT NOT NULL,
				file_id TEXT NOT NULL,
				version INTEGER NOT NULL CHECK (version >= 1),
				origin TEXT NOT NULL,
				notes TEXT NOT NULL DEFAULT '',
				status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'changes_requested', 'superseded')),
				decision_note TEXT NOT NULL DEFAULT '',
				supersedes_id TEXT NOT NULL DEFAULT '',
				superseded_by TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				decided_at TEXT NOT NULL DEFAULT ''
			)`,
			`CREATE INDEX reviews_status_idx ON reviews (status)`,
			`CREATE TABLE requests (
				id TEXT PRIMARY KEY,
				device_path TEXT NOT NULL,
				opc_path TEXT NOT NULL,
				file_id TEXT NOT NULL DEFAULT '',
				scope TEXT NOT NULL CHECK (scope IN ('page', 'notebook')),
				page INTEGER NOT NULL DEFAULT 0,
				instruction TEXT NOT NULL DEFAULT '',
				status TEXT NOT NULL CHECK (status IN ('open', 'claimed', 'done', 'failed')),
				claimed_by TEXT NOT NULL DEFAULT '',
				claimed_at TEXT NOT NULL DEFAULT '',
				result TEXT NOT NULL DEFAULT '',
				failure_reason TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				closed_at TEXT NOT NULL DEFAULT ''
			)`,
			`CREATE INDEX requests_status_idx ON requests (status)`,
		},
	},
	{
		version: 5,
		statements: []string{
			// Webhook events are written with the review/request change, and
			// deliveries are drained at least once by a separate worker.
			`CREATE TABLE webhook_events (
				id TEXT PRIMARY KEY,
				event_type TEXT NOT NULL,
				item_id TEXT NOT NULL,
				item_kind TEXT NOT NULL CHECK (item_kind IN ('review', 'request')),
				item_status TEXT NOT NULL,
				created_at TEXT NOT NULL
			)`,
			`CREATE TABLE webhook_deliveries (
				event_id TEXT NOT NULL REFERENCES webhook_events(id) ON DELETE CASCADE,
				subscriber TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'failed')),
				attempts INTEGER NOT NULL DEFAULT 0,
				next_attempt_at TEXT NOT NULL,
				delivered_at TEXT NOT NULL DEFAULT '',
				last_error TEXT NOT NULL DEFAULT '',
				PRIMARY KEY (event_id, subscriber)
			)`,
			`CREATE INDEX webhook_deliveries_due_idx
			 ON webhook_deliveries (status, next_attempt_at)`,
		},
	},
	{
		version: 6,
		statements: []string{
			// The weekly wiki steward adds a third request scope. SQLite
			// cannot widen an existing CHECK constraint, so rebuild the
			// table and copy every page and notebook request across.
			`CREATE TABLE requests_v6 (
				id TEXT PRIMARY KEY,
				device_path TEXT NOT NULL,
				opc_path TEXT NOT NULL,
				file_id TEXT NOT NULL DEFAULT '',
				scope TEXT NOT NULL CHECK (scope IN ('page', 'notebook', 'wiki')),
				page INTEGER NOT NULL DEFAULT 0,
				instruction TEXT NOT NULL DEFAULT '',
				status TEXT NOT NULL CHECK (status IN ('open', 'claimed', 'done', 'failed')),
				claimed_by TEXT NOT NULL DEFAULT '',
				claimed_at TEXT NOT NULL DEFAULT '',
				result TEXT NOT NULL DEFAULT '',
				failure_reason TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				closed_at TEXT NOT NULL DEFAULT ''
			)`,
			`INSERT INTO requests_v6 (
				id, device_path, opc_path, file_id, scope, page, instruction, status,
				claimed_by, claimed_at, result, failure_reason, created_at, updated_at, closed_at
			)
			SELECT id, device_path, opc_path, file_id, scope, page, instruction, status,
				claimed_by, claimed_at, result, failure_reason, created_at, updated_at, closed_at
			FROM requests`,
			`DROP TABLE requests`,
			`ALTER TABLE requests_v6 RENAME TO requests`,
			`CREATE INDEX requests_status_idx ON requests (status)`,
		},
	},
}

func (s *Store) migrate(ctx context.Context, from int) error {
	for _, step := range migrations {
		if step.version <= from {
			continue
		}
		if step.version != from+1 {
			return fmt.Errorf("no state migration from version %d to %d", from, step.version)
		}
		if err := s.applyMigration(ctx, step); err != nil {
			return err
		}
		from = step.version
	}
	if from != schemaVersion {
		return fmt.Errorf("no state migration from version %d to %d", from, schemaVersion)
	}
	return nil
}

func (s *Store) applyMigration(ctx context.Context, step migration) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin state migration %d: %w", step.version, err)
	}
	defer func() { _ = tx.Rollback() }()

	for _, statement := range step.statements {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("migrate state to version %d: %w", step.version, err)
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE schema_version SET version = ?`, step.version); err != nil {
		return fmt.Errorf("record state migration %d: %w", step.version, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit state migration %d: %w", step.version, err)
	}
	return nil
}

// Tx runs fn in a transaction. Returning an error from fn rolls back every
// write; returning nil commits them. The callback must use the Tx rather than
// the Store, and Tx must not be nested, because the store uses a single
// database connection.
func (s *Store) Tx(ctx context.Context, fn func(*Tx) error) error {
	if fn == nil {
		return errors.New("state transaction function is nil")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin state transaction: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if err := fn(&Tx{data: &data{
		q:           tx,
		now:         s.now,
		subscribers: append([]WebhookSubscriber(nil), s.data.subscribers...),
	}}); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit state transaction: %w", err)
	}
	return nil
}

// Cursor returns the stored OPC sync token, or an empty string when unset.
func (d *data) Cursor(ctx context.Context) (string, error) {
	var cursor string
	err := d.q.QueryRowContext(ctx, `SELECT value FROM meta WHERE key = ?`, cursorKey).Scan(&cursor)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("read cursor: %w", err)
	}
	return cursor, nil
}

// SetCursor stores the OPC sync token. An empty value clears it.
func (d *data) SetCursor(ctx context.Context, cursor string) error {
	_, err := d.q.ExecContext(ctx,
		`INSERT INTO meta (key, value) VALUES (?, ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		cursorKey, cursor)
	if err != nil {
		return fmt.Errorf("write cursor: %w", err)
	}
	return nil
}

// Close closes the state database.
func (s *Store) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}
