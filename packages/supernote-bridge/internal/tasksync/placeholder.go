// Package tasksync is a compile-time placeholder for the OPC-to-CalDAV task
// sync. The real implementation is developed on another branch; this file
// only lets the bridge wiring compile against the agreed API.
package tasksync

import (
	"context"
	"log/slog"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/caldav"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

// OPC is the OPC task surface the sync uses. *opc.Client satisfies it.
type OPC interface {
	ListTasks(ctx context.Context, includeCompleted bool) ([]opc.Task, error)
	CreateTask(ctx context.Context, t opc.NewTask) (opc.Task, error)
	UpdateTask(ctx context.Context, u opc.TaskUpdate) error
}

// TaskList is the CalDAV task-list adapter returned by NewTaskList.
type TaskList interface{}

// NewTaskList adapts a CalDAV client and collection to TaskList.
func NewTaskList(c *caldav.Client, col caldav.Collection) TaskList {
	return nil
}

// Options configures a Syncer.
type Options struct {
	OPC    OPC
	List   TaskList
	Store  *state.Store
	DryRun bool
	Loc    *time.Location
	Now    func() time.Time
	Logger *slog.Logger
}

// Result counts the changes one sync run made.
type Result struct {
	CreatedRemote  int
	UpdatedRemote  int
	DeletedRemote  int
	CompletedLocal int
	ReopenedLocal  int
	Skipped        int
}

// Syncer syncs OPC tasks with the Fastmail VTODO list.
type Syncer struct{}

// New creates a Syncer.
func New(opts Options) *Syncer {
	return &Syncer{}
}

// Run performs one sync pass.
func (s *Syncer) Run(ctx context.Context) (Result, error) {
	return Result{}, nil
}
