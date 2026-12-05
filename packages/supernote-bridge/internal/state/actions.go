package state

import (
	"context"
	"errors"
	"fmt"
	"time"
)

// Action is one entry in the bridge's append-only activity log.
type Action struct {
	ID     int64
	At     time.Time
	Kind   string
	Ref    string
	Detail string
}

// LogAction appends an action to the activity log.
func (d *data) LogAction(ctx context.Context, kind, ref, detail string) error {
	if kind == "" {
		return errors.New("action kind is empty")
	}
	_, err := d.q.ExecContext(ctx,
		`INSERT INTO actions (at, kind, ref, detail) VALUES (?, ?, ?, ?)`,
		formatTime(d.now()), kind, ref, detail)
	if err != nil {
		return fmt.Errorf("log action %q: %w", kind, err)
	}
	return nil
}

// RecentActions returns up to limit actions, newest first. A limit of zero or
// less returns no actions.
func (d *data) RecentActions(ctx context.Context, limit int) ([]Action, error) {
	if limit <= 0 {
		return nil, nil
	}
	rows, err := d.q.QueryContext(ctx,
		`SELECT id, at, kind, ref, detail FROM actions ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, fmt.Errorf("list recent actions: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var actions []Action
	for rows.Next() {
		var action Action
		var at string
		if err := rows.Scan(&action.ID, &at, &action.Kind, &action.Ref, &action.Detail); err != nil {
			return nil, fmt.Errorf("list recent actions: %w", err)
		}
		if action.At, err = parseTime("action at", at); err != nil {
			return nil, err
		}
		actions = append(actions, action)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list recent actions: %w", err)
	}
	return actions, nil
}
