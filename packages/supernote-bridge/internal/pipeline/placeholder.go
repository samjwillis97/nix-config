// Package pipeline is a compile-time placeholder for the page-to-task/event
// pipeline. The real implementation is developed on another branch; this file
// only lets the bridge wiring compile against the agreed API.
package pipeline

import (
	"context"
	"log/slog"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/caldav"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/infer"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

// OPC is the OPC tool surface the pipeline uses. *opc.Client satisfies it.
type OPC interface {
	GetNotebookTranscript(ctx context.Context, fileID string) ([]opc.Page, error)
	ListTasks(ctx context.Context, includeCompleted bool) ([]opc.Task, error)
	CreateTask(ctx context.Context, t opc.NewTask) (opc.Task, error)
	UpdateTask(ctx context.Context, u opc.TaskUpdate) error
	UploadNote(ctx context.Context, dir, fileName, title, markdown, reason string) (opc.Note, error)
	AppendPages(ctx context.Context, fileID, markdown, reason string) error
	FindFile(ctx context.Context, path string) (opc.Note, error)
}

// Calendar writes events to the Fastmail calendar.
type Calendar interface {
	PutEvent(ctx context.Context, e caldav.Event, ifMatch string) (href, etag string, err error)
}

// NewCalendar adapts a CalDAV client and collection to Calendar.
func NewCalendar(c *caldav.Client, col caldav.Collection) Calendar {
	return nil
}

// Outbox names the notebook that records dry-run proposals.
type Outbox struct {
	Dir, FileName string
}

// Options configures a Pipeline.
type Options struct {
	OPC           OPC
	LLM           infer.Completer
	Calendar      Calendar
	Store         *state.Store
	Loc           *time.Location
	DryRun        bool
	MinConfidence float64
	Outbox        Outbox
	Now           func() time.Time
	Logger        *slog.Logger
}

// Pipeline processes one notebook file at a time.
type Pipeline struct{}

// New creates a Pipeline.
func New(opts Options) *Pipeline {
	return &Pipeline{}
}

// HandleFile processes the pages of one notebook file.
func (p *Pipeline) HandleFile(ctx context.Context, fileID, filePath string) error {
	return nil
}
