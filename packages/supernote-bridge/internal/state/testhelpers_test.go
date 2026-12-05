package state

import (
	"database/sql"
	"testing"
	"time"
)

var testTime = time.Date(2026, time.January, 2, 3, 4, 5, 123456789, time.UTC)

func fixedClock(t time.Time) func() time.Time {
	return func() time.Time { return t }
}

func openTestStore(t *testing.T, dir string, now func() time.Time) *Store {
	t.Helper()
	store, err := open(dir, now)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return store
}

func openRaw(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatalf("open raw database: %v", err)
	}
	return db
}

func createRawDatabase(t *testing.T, path string, statements ...string) {
	t.Helper()
	db := openRaw(t, path)
	defer func() { _ = db.Close() }()
	for _, statement := range statements {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("exec %q: %v", statement, err)
		}
	}
}

func tableExists(t *testing.T, db *sql.DB, name string) bool {
	t.Helper()
	var count int
	if err := db.QueryRow(
		`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`, name).Scan(&count); err != nil {
		t.Fatalf("look up table %q: %v", name, err)
	}
	return count > 0
}

func countRows(t *testing.T, db *sql.DB, table string) int {
	t.Helper()
	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM ` + table).Scan(&count); err != nil {
		t.Fatalf("count rows in %q: %v", table, err)
	}
	return count
}

func testItem(id string) Item {
	return Item{
		ID:         id,
		FileID:     "file-1",
		PageID:     "page-1",
		Kind:       ItemKindTask,
		Text:       "text " + id,
		Quote:      "quote " + id,
		Confidence: 0.75,
		Payload:    `{"id":"` + id + `"}`,
		Status:     ItemStatusProposed,
	}
}
