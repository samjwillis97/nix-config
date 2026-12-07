package state

import (
	"context"
	"path/filepath"
	"testing"
)

// oldSchemaV1 is the DDL the previous version of this package created. The
// migration tests build a database with it to prove that upgrading a real
// deployed state file preserves its data.
var oldSchemaV1 = []string{
	`CREATE TABLE schema_version (version INTEGER NOT NULL)`,
	`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
}

func oldSchemaStatements(extra ...string) []string {
	statements := make([]string, 0, len(oldSchemaV1)+len(extra))
	statements = append(statements, oldSchemaV1...)
	return append(statements, extra...)
}

func TestMigrationFromOldSchema(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	path := filepath.Join(dir, "state.db")
	createRawDatabase(t, path,
		oldSchemaStatements(
			`INSERT INTO schema_version (version) VALUES (1)`,
			`INSERT INTO meta (key, value) VALUES ('opc_sync_token', 'cursor-old')`,
			`INSERT INTO meta (key, value) VALUES ('other', 'kept')`,
		)...,
	)

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open old database: %v", err)
	}

	cursor, err := store.Cursor(ctx)
	if err != nil {
		t.Fatalf("Cursor: %v", err)
	}
	if cursor != "cursor-old" {
		t.Fatalf("cursor = %q, want cursor-old", cursor)
	}
	var other string
	if err := store.db.QueryRowContext(ctx,
		`SELECT value FROM meta WHERE key = 'other'`).Scan(&other); err != nil {
		t.Fatalf("read preserved meta row: %v", err)
	}
	if other != "kept" {
		t.Fatalf("meta other = %q, want kept", other)
	}

	var version int
	if err := store.db.QueryRowContext(ctx,
		`SELECT version FROM schema_version LIMIT 1`).Scan(&version); err != nil {
		t.Fatalf("read schema version: %v", err)
	}
	if version != schemaVersion {
		t.Fatalf("schema version = %d, want %d", version, schemaVersion)
	}
	for _, table := range []string{
		"pages", "items", "task_map", "event_map", "actions",
		"reviews", "requests", "webhook_events", "webhook_deliveries",
	} {
		if !tableExists(t, store.db, table) {
			t.Fatalf("migrated database is missing table %q", table)
		}
	}

	if err := store.SetPageHash(ctx, "file-1", "page-1", "hash-1"); err != nil {
		t.Fatalf("SetPageHash on migrated database: %v", err)
	}
	if err := store.UpsertItem(ctx, testItem("item-1")); err != nil {
		t.Fatalf("UpsertItem on migrated database: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	reopened, err := Open(dir)
	if err != nil {
		t.Fatalf("reopen migrated database: %v", err)
	}
	defer func() { _ = reopened.Close() }()

	cursor, err = reopened.Cursor(ctx)
	if err != nil {
		t.Fatalf("Cursor after reopen: %v", err)
	}
	if cursor != "cursor-old" {
		t.Fatalf("cursor after reopen = %q, want cursor-old", cursor)
	}
	hash, ok, err := reopened.PageHash(ctx, "file-1", "page-1")
	if err != nil {
		t.Fatalf("PageHash after reopen: %v", err)
	}
	if !ok || hash != "hash-1" {
		t.Fatalf("page hash after reopen = %q, %v, want hash-1, true", hash, ok)
	}
	if _, err := reopened.Item(ctx, "item-1"); err != nil {
		t.Fatalf("Item after reopen: %v", err)
	}
	if count := countRows(t, reopened.db, "schema_version"); count != 1 {
		t.Fatalf("schema_version rows after reopen = %d, want 1", count)
	}
}

func TestFailedMigrationRollsBack(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.db")
	createRawDatabase(t, path,
		oldSchemaStatements(
			`INSERT INTO schema_version (version) VALUES (1)`,
			`INSERT INTO meta (key, value) VALUES ('opc_sync_token', 'cursor-old')`,
			// The migration's final statement creates actions, so this
			// conflict fails after pages, items, task_map and event_map have
			// already been created in the same transaction.
			`CREATE TABLE actions (placeholder INTEGER NOT NULL)`,
		)...,
	)

	store, err := Open(dir)
	if err == nil {
		_ = store.Close()
		t.Fatal("Open succeeded, want a migration error")
	}

	db := openRaw(t, path)
	defer func() { _ = db.Close() }()

	var version int
	if err := db.QueryRow(`SELECT version FROM schema_version LIMIT 1`).Scan(&version); err != nil {
		t.Fatalf("read schema version: %v", err)
	}
	if version != 1 {
		t.Fatalf("schema version after failed migration = %d, want 1", version)
	}
	for _, table := range []string{"pages", "items", "task_map", "event_map"} {
		if tableExists(t, db, table) {
			t.Fatalf("table %q survived a failed migration", table)
		}
	}
	if !tableExists(t, db, "actions") {
		t.Fatal("pre-existing actions table disappeared")
	}
	var cursor string
	if err := db.QueryRow(`SELECT value FROM meta WHERE key = 'opc_sync_token'`).Scan(&cursor); err != nil {
		t.Fatalf("read cursor after failed migration: %v", err)
	}
	if cursor != "cursor-old" {
		t.Fatalf("cursor after failed migration = %q, want cursor-old", cursor)
	}
}

func TestOpenTwiceIsNoOp(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("first Open: %v", err)
	}
	if err := store.SetPageHash(ctx, "file-1", "page-1", "hash-1"); err != nil {
		t.Fatalf("SetPageHash: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	reopened, err := Open(dir)
	if err != nil {
		t.Fatalf("second Open: %v", err)
	}
	defer func() { _ = reopened.Close() }()

	var version int
	if err := reopened.db.QueryRowContext(ctx,
		`SELECT version FROM schema_version LIMIT 1`).Scan(&version); err != nil {
		t.Fatalf("read schema version: %v", err)
	}
	if version != schemaVersion {
		t.Fatalf("schema version = %d, want %d", version, schemaVersion)
	}
	if count := countRows(t, reopened.db, "schema_version"); count != 1 {
		t.Fatalf("schema_version rows = %d, want 1", count)
	}
	hash, ok, err := reopened.PageHash(ctx, "file-1", "page-1")
	if err != nil {
		t.Fatalf("PageHash: %v", err)
	}
	if !ok || hash != "hash-1" {
		t.Fatalf("page hash = %q, %v, want hash-1, true", hash, ok)
	}
}

func TestMigrationFromVersionFiveKeepsRequestsAndAddsWikiScope(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	createRawDatabase(t, filepath.Join(dir, "state.db"),
		oldSchemaStatements(
			`INSERT INTO schema_version (version) VALUES (5)`,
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
			`INSERT INTO requests (
				id, device_path, opc_path, file_id, scope, page, instruction, status,
				claimed_by, claimed_at, result, failure_reason, created_at, updated_at, closed_at
			) VALUES (
				'req_old', '/storage/emulated/0/Note/DAILY.note', '/NOTE/Note/DAILY.note',
				'42', 'page', 2, 'old instruction', 'open', '', '', '', '',
				'2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', ''
			)`,
		)...,
	)

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open version 5 database: %v", err)
	}
	defer func() { _ = store.Close() }()

	old, err := store.Request(ctx, "req_old")
	if err != nil {
		t.Fatalf("read preserved request: %v", err)
	}
	if old.Scope != RequestScopePage || old.Page != 2 || old.FileID != "42" ||
		old.Instruction != "old instruction" || old.Status != RequestStatusOpen {
		t.Fatalf("preserved request = %+v", old)
	}

	wiki, created, err := store.CreateWikiRequest(ctx, "clean the wiki")
	if err != nil {
		t.Fatalf("create wiki request after migration: %v", err)
	}
	if !created || wiki.Scope != RequestScopeWiki {
		t.Fatalf("wiki request = %+v, created %v", wiki, created)
	}
}

func TestMigrationFromVersionTwoKeepsPagesAndAddsEmptyText(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	createRawDatabase(t, filepath.Join(dir, "state.db"),
		oldSchemaStatements(
			`INSERT INTO schema_version (version) VALUES (2)`,
			`CREATE TABLE pages (
				file_id TEXT NOT NULL,
				page_id TEXT NOT NULL,
				hash TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				PRIMARY KEY (file_id, page_id)
			)`,
			`INSERT INTO pages (file_id, page_id, hash, updated_at) VALUES ('file-1', 'page-1', 'hash-1', '2026-12-05T00:00:00Z')`,
		)...,
	)

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open version 2 database: %v", err)
	}
	defer func() { _ = store.Close() }()

	hash, ok, err := store.PageHash(ctx, "file-1", "page-1")
	if err != nil || !ok || hash != "hash-1" {
		t.Fatalf("PageHash = %q, %v, %v, want the existing hash kept", hash, ok, err)
	}
	if text, err := store.PageText(ctx, "file-1", "page-1"); err != nil || text != "" {
		t.Fatalf("PageText = %q, %v, want empty for a row from before text was stored", text, err)
	}
	var version int
	if err := store.db.QueryRowContext(ctx, `SELECT version FROM schema_version LIMIT 1`).Scan(&version); err != nil {
		t.Fatal(err)
	}
	if version != schemaVersion {
		t.Fatalf("schema version = %d, want %d", version, schemaVersion)
	}
}
