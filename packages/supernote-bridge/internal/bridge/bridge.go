// Package bridge turns authenticated OPC webhook kicks into ordered event catch-up.
package bridge

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
)

const (
	maxWebhookBody  = 1 << 20
	eventPageLimit  = 200
	signaturePrefix = "sha256="
)

var (
	noteEventTypes = []string{"note.*"}
	selfActors     = []string{"self"}
)

// EventSource is the part of the OPC client the worker uses.
type EventSource interface {
	ListEvents(ctx context.Context, syncToken string, eventTypes, excludeActors []string, limit int) (opc.EventsPage, error)
}

// CursorStore is the part of the state store the worker uses.
type CursorStore interface {
	Cursor(ctx context.Context) (string, error)
	SetCursor(ctx context.Context, cursor string) error
}

// FileHandler processes one notebook file after OPC reports that processing
// completed.
type FileHandler interface {
	HandleFile(ctx context.Context, fileID, filePath string) error
}

// Job is periodic work run by the bridge's single worker.
type Job struct {
	Name     string
	Interval time.Duration
	Run      func(ctx context.Context) error
}

// Options configures a Bridge.
type Options struct {
	Source            EventSource
	Store             CursorStore
	WebhookSecret     []byte
	Notebooks         []string
	ReconcileInterval time.Duration
	Handler           FileHandler
	Jobs              []Job
	Logger            *slog.Logger
}

// Bridge serves the webhook and runs the single catch-up worker.
type Bridge struct {
	source    EventSource
	store     CursorStore
	secret    []byte
	allowed   map[string]struct{}
	reconcile time.Duration
	handler   FileHandler
	jobs      []Job
	log       *slog.Logger
	kick      chan struct{}
	process   func(context.Context, opc.Event) error
	now       func() time.Time
	newTimer  func(time.Duration) (<-chan time.Time, func())
}

// New creates a Bridge.
func New(opts Options) *Bridge {
	allowed := make(map[string]struct{}, len(opts.Notebooks))
	for _, name := range opts.Notebooks {
		allowed[name] = struct{}{}
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	b := &Bridge{
		source:    opts.Source,
		store:     opts.Store,
		secret:    opts.WebhookSecret,
		allowed:   allowed,
		reconcile: opts.ReconcileInterval,
		handler:   opts.Handler,
		jobs:      append([]Job(nil), opts.Jobs...),
		log:       logger,
		kick:      make(chan struct{}, 1),
		now:       time.Now,
		newTimer: func(wait time.Duration) (<-chan time.Time, func()) {
			timer := time.NewTimer(wait)
			return timer.C, func() { timer.Stop() }
		},
	}
	b.process = b.Process
	return b
}

// Handler returns the bridge's HTTP routes.
func (b *Bridge) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /webhook", b.handleWebhook)
	mux.HandleFunc("GET /healthz", b.handleHealth)
	return mux
}

func (b *Bridge) handleWebhook(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxWebhookBody))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			http.Error(w, "request body too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "read request body", http.StatusBadRequest)
		return
	}

	if !b.validSignature(body, r.Header.Get("X-Supernote-Signature")) {
		http.Error(w, "invalid signature", http.StatusUnauthorized)
		return
	}

	var envelope struct {
		EventType string `json:"eventType"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		http.Error(w, "invalid event envelope", http.StatusBadRequest)
		return
	}

	kicked := strings.HasPrefix(envelope.EventType, "note.")
	b.log.Info("webhook accepted", "event_type", envelope.EventType, "kicked", kicked)
	if kicked {
		b.kickWorker()
	}
	w.WriteHeader(http.StatusOK)
}

func (b *Bridge) handleHealth(w http.ResponseWriter, _ *http.Request) {
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, "ok\n")
}

func (b *Bridge) validSignature(body []byte, header string) bool {
	encoded, ok := strings.CutPrefix(header, signaturePrefix)
	if !ok {
		return false
	}
	signature, err := hex.DecodeString(encoded)
	if err != nil || len(signature) != sha256.Size {
		return false
	}
	mac := hmac.New(sha256.New, b.secret)
	_, _ = mac.Write(body)
	return hmac.Equal(signature, mac.Sum(nil))
}

func (b *Bridge) kickWorker() {
	select {
	case b.kick <- struct{}{}:
	default:
	}
}

// Run catches up at startup, then on each kick and reconcile tick, and runs
// periodic jobs on their own intervals. Everything runs in this one goroutine,
// so a job never overlaps catch-up. It stops between pages when ctx is
// cancelled so the current page can finish.
func (b *Bridge) Run(ctx context.Context) {
	var tick <-chan time.Time
	if b.reconcile > 0 {
		ticker := time.NewTicker(b.reconcile)
		defer ticker.Stop()
		tick = ticker.C
	}

	b.runCatchUp(ctx)
	jobs := b.startJobs(ctx)
	for {
		if ctx.Err() != nil {
			return
		}

		var jobTimer <-chan time.Time
		stopJobTimer := func() {}
		if next, ok := nextJobTime(jobs); ok {
			wait := next.Sub(b.now())
			if wait < 0 {
				wait = 0
			}
			jobTimer, stopJobTimer = b.newTimer(wait)
		}

		select {
		case <-ctx.Done():
			stopJobTimer()
			return
		case <-b.kick:
			stopJobTimer()
			b.runCatchUp(ctx)
		case <-tick:
			stopJobTimer()
			b.runCatchUp(ctx)
		case <-jobTimer:
			stopJobTimer()
			b.runDueJobs(ctx, jobs)
		}
	}
}

type scheduledJob struct {
	job  Job
	next time.Time
}

// startJobs runs each accepted job once after the first catch-up and schedules
// its first interval.
func (b *Bridge) startJobs(ctx context.Context) []scheduledJob {
	jobs := make([]scheduledJob, 0, len(b.jobs))
	for _, job := range b.jobs {
		if job.Run == nil || job.Interval <= 0 {
			b.log.Warn("skipping periodic job with no run function or a non-positive interval",
				"job", job.Name, "interval", job.Interval)
			continue
		}
		if ctx.Err() != nil {
			return jobs
		}
		b.runJob(ctx, job)
		jobs = append(jobs, scheduledJob{job: job, next: b.now().Add(job.Interval)})
	}
	return jobs
}

func nextJobTime(jobs []scheduledJob) (time.Time, bool) {
	if len(jobs) == 0 {
		return time.Time{}, false
	}
	next := jobs[0].next
	for _, job := range jobs[1:] {
		if job.next.Before(next) {
			next = job.next
		}
	}
	return next, true
}

func (b *Bridge) runDueJobs(ctx context.Context, jobs []scheduledJob) {
	now := b.now()
	for i := range jobs {
		if jobs[i].next.After(now) {
			continue
		}
		if ctx.Err() != nil {
			return
		}
		b.runJob(ctx, jobs[i].job)
		jobs[i].next = b.now().Add(jobs[i].job.Interval)
	}
}

func (b *Bridge) runJob(ctx context.Context, job Job) {
	if err := job.Run(ctx); err != nil {
		if ctx.Err() != nil {
			b.log.Debug("periodic job stopped during shutdown", "job", job.Name, "error", err)
			return
		}
		b.log.Error("periodic job failed", "job", job.Name, "error", err)
	}
}

func (b *Bridge) runCatchUp(ctx context.Context) {
	if err := b.catchUp(ctx); err != nil {
		b.log.Error("OPC event catch-up failed", "error", err)
	}
}

func (b *Bridge) catchUp(ctx context.Context) error {
	return b.catchUpWith(ctx, b.process)
}

func (b *Bridge) catchUpWith(ctx context.Context, process func(context.Context, opc.Event) error) error {
	if ctx.Err() != nil {
		return nil
	}
	pageCtx := context.WithoutCancel(ctx)
	cursor, err := b.store.Cursor(pageCtx)
	if err != nil {
		return fmt.Errorf("read event cursor: %w", err)
	}
	if cursor == "" {
		b.log.Info("no stored OPC event cursor; fast-forwarding to the end of the event log")
		return b.fastForward(ctx)
	}

	for {
		if ctx.Err() != nil {
			return nil
		}
		page, err := b.source.ListEvents(pageCtx, cursor, noteEventTypes, selfActors, eventPageLimit)
		if errors.Is(err, opc.ErrCursorExpired) {
			b.log.Warn("OPC event cursor expired; fast-forwarding to the end of the event log", "error", err)
			if err := b.store.SetCursor(pageCtx, ""); err != nil {
				return fmt.Errorf("clear expired event cursor: %w", err)
			}
			return b.fastForward(ctx)
		}
		if err != nil {
			return fmt.Errorf("list OPC events: %w", err)
		}

		for _, event := range page.Events {
			if err := process(ctx, event); err != nil {
				return fmt.Errorf("process event %s: %w", event.Seq, err)
			}
		}

		if page.NextSyncToken == "" {
			if page.HasMore {
				return errors.New("OPC returned more events with an empty next sync token")
			}
			return nil
		}
		if err := b.store.SetCursor(pageCtx, page.NextSyncToken); err != nil {
			return fmt.Errorf("store event cursor: %w", err)
		}
		cursor = page.NextSyncToken
		if !page.HasMore {
			return nil
		}
	}
}

func (b *Bridge) fastForward(ctx context.Context) error {
	pageCtx := context.WithoutCancel(ctx)
	token := ""
	for {
		if ctx.Err() != nil {
			return nil
		}
		page, err := b.source.ListEvents(pageCtx, token, noteEventTypes, selfActors, eventPageLimit)
		if err != nil {
			return fmt.Errorf("fast-forward OPC events: %w", err)
		}
		if page.HasMore && page.NextSyncToken == "" {
			return errors.New("OPC returned more events with an empty next sync token during fast-forward")
		}
		if page.HasMore {
			token = page.NextSyncToken
			continue
		}
		if err := b.store.SetCursor(pageCtx, page.NextSyncToken); err != nil {
			return fmt.Errorf("store fast-forwarded event cursor: %w", err)
		}
		b.log.Info("fast-forwarded OPC event cursor to the end of the event log", "sync_token", page.NextSyncToken)
		return nil
	}
}

// Process handles one new event. A completed page-processing event for an
// allowlisted notebook is handed to the configured FileHandler; everything
// else is logged only.
func (b *Bridge) Process(ctx context.Context, event opc.Event) error {
	filePath := payloadFilePath(event.Payload)
	if filePath != "" && !b.notebookAllowed(filePath) {
		b.log.Debug("skipping event for notebook outside allowlist",
			"event_type", event.EventType, "seq", event.Seq, "file_path", filePath)
		return nil
	}

	fileID := payloadFileID(event.Payload)
	attrs := []any{"event_type", event.EventType, "seq", event.Seq}
	if filePath != "" {
		attrs = append(attrs, "file_path", filePath)
	}
	if fileID != "" {
		attrs = append(attrs, "file_id", fileID)
	}
	b.log.Info("processing notebook event", attrs...)

	if b.handler == nil ||
		event.EventType != "note.processing_completed" ||
		fileID == "" ||
		filePath == "" {
		return nil
	}
	if err := b.handler.HandleFile(ctx, fileID, filePath); err != nil {
		b.log.Error("notebook file handler failed",
			"event_type", event.EventType, "seq", event.Seq,
			"file_path", filePath, "file_id", fileID, "error", err)
		return fmt.Errorf("handle file %s: %w", fileID, err)
	}
	return nil
}

func (b *Bridge) notebookAllowed(filePath string) bool {
	_, ok := b.allowed[path.Base(filePath)]
	return ok
}

func payloadFilePath(payload json.RawMessage) string {
	if len(payload) == 0 {
		return ""
	}
	var fields struct {
		FilePath      string `json:"file_path"`
		FilePathCamel string `json:"filePath"`
	}
	if err := json.Unmarshal(payload, &fields); err != nil {
		return ""
	}
	if fields.FilePath != "" {
		return fields.FilePath
	}
	return fields.FilePathCamel
}

func payloadFileID(payload json.RawMessage) string {
	if len(payload) == 0 {
		return ""
	}
	var fields struct {
		FileID      string `json:"file_id"`
		FileIDCamel string `json:"fileId"`
	}
	if err := json.Unmarshal(payload, &fields); err != nil {
		return ""
	}
	if fields.FileID != "" {
		return fields.FileID
	}
	return fields.FileIDCamel
}
