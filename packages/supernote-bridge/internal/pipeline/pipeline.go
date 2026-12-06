// Package pipeline turns the changed pages of a processed notebook into
// Supernote To-Do tasks and Fastmail calendar events, with every write made
// idempotent so a page can be re-processed whenever its handwriting changes.
package pipeline

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/caldav"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/infer"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

const (
	// maxExternalWrites bounds the tasks and events one notebook may write in
	// one run. Remaining items are proposed instead.
	maxExternalWrites = 20

	// proposalActionKind records that a proposal was shown in the outbox. The
	// action ref is the item ID and the detail is the proposal's content hash.
	proposalActionKind = "proposal_shown"

	// actionScanLimit bounds the action log read used to avoid showing the
	// same proposal twice.
	actionScanLimit = 4096
)

// OPC is the part of *opc.Client the pipeline uses.
type OPC interface {
	GetNotebookTranscript(ctx context.Context, fileID string) ([]opc.Page, error)
	CreateTask(ctx context.Context, t opc.NewTask) (opc.Task, error)
	UpdateTask(ctx context.Context, u opc.TaskUpdate) error
	ListTasks(ctx context.Context, includeCompleted bool) ([]opc.Task, []opc.TaskGroup, error)
	FindFile(ctx context.Context, path string) (opc.Note, error)
	UploadNote(ctx context.Context, dir, fileName, title, markdown, reason string) (opc.Note, error)
	AppendPages(ctx context.Context, fileID, markdown, reason string) error
}

// Calendar writes events to the Fastmail calendar. The adapter below implements
// it over internal/caldav.
type Calendar interface {
	// PutEvent writes an event. An empty ifMatch creates the object only when
	// it does not exist; caldav.ErrPreconditionFailed reports a stale etag.
	PutEvent(ctx context.Context, e caldav.Event, ifMatch string) (href, etag string, err error)
}

// Outbox names the notebook that shows proposals to the tablet's owner.
type Outbox struct {
	Dir, FileName string
}

// Options configures a Pipeline.
type Options struct {
	OPC           OPC
	LLM           infer.Completer // nil => HandleFile returns a clear error
	Calendar      Calendar        // nil => events are only proposed, never written
	Store         *state.Store
	Loc           *time.Location // Australia/Sydney in production
	MinConfidence float64        // items below this are proposed, not written
	Outbox        Outbox
	Now           func() time.Time // nil => time.Now
	Logger        *slog.Logger
}

// Pipeline processes notebook transcripts into tasks, events and proposals.
type Pipeline struct {
	opc           OPC
	llm           infer.Completer
	calendar      Calendar
	store         *state.Store
	loc           *time.Location
	minConfidence float64
	outbox        Outbox
	now           func() time.Time
	log           *slog.Logger
}

var _ OPC = (*opc.Client)(nil)

// New creates a Pipeline. Nil optional values get safe defaults; a missing
// required client is reported by HandleFile rather than by New.
func New(opts Options) *Pipeline {
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	loc := opts.Loc
	if loc == nil {
		loc = time.Local
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	return &Pipeline{
		opc:           opts.OPC,
		llm:           opts.LLM,
		calendar:      opts.Calendar,
		store:         opts.Store,
		loc:           loc,
		minConfidence: opts.MinConfidence,
		outbox:        opts.Outbox,
		now:           now,
		log:           logger,
	}
}

// HandleFile processes one notebook. Per-page failures are logged and skipped
// so a bad page never blocks the event cursor; only cancellation and a failed
// transcript fetch are returned.
func (p *Pipeline) HandleFile(ctx context.Context, fileID, filePath string) error {
	if p == nil {
		return errors.New("pipeline: nil pipeline")
	}
	if p.llm == nil {
		return errors.New("pipeline: language model completer is not configured")
	}
	if p.opc == nil {
		return errors.New("pipeline: OPC client is not configured")
	}
	if p.store == nil {
		return errors.New("pipeline: state store is not configured")
	}

	pages, err := p.opc.GetNotebookTranscript(ctx, fileID)
	if err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return ctxErr
		}
		return fmt.Errorf("pipeline: fetch transcript for %q: %w", fileID, err)
	}

	run := &fileRun{fileID: fileID, filePath: opcNotebookPath(filePath)}
	if len(pages) > 0 {
		if err := p.loadTaskState(ctx, run); err != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				return ctxErr
			}
			p.log.Warn("could not list OPC tasks; new tasks will be ungrouped",
				"file_id", fileID, "error", err)
		}
	}
	for _, page := range pages {
		if err := ctx.Err(); err != nil {
			return err
		}
		p.handlePage(ctx, page, run)
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	if err := p.flushOutbox(ctx, fileID, filePath, run); err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return ctxErr
		}
		p.log.Warn("outbox update failed", "file_id", fileID, "error", err)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return nil
}

// fileRun carries state shared by every page of one HandleFile call.
type fileRun struct {
	fileID   string
	filePath string // OPC notebook path, such as /NOTE/DAILY.note

	tasks       []opc.Task
	taskGroups  []opc.TaskGroup
	tasksLoaded bool
	tasksErr    error

	external  int
	capHit    bool
	proposals []proposal
}

// pageRun collects the rows and writes produced while processing one page.
type pageRun struct {
	fileID   string
	pageID   string
	pageGUID string // transcript Page ID, empty when the transcript has none
	page     int
	rows     []state.Item
	maps     []state.EventMap
	actions  []action
	seen     map[string]bool
	success  bool
	text     string // the page text the model read, stored with the page hash
}

type action struct {
	kind   string
	ref    string
	detail string
}

func (p *Pipeline) handlePage(ctx context.Context, page opc.Page, run *fileRun) {
	pageID := pageIdentity(page)
	hash := textHash(page.Text)
	if hash == "" {
		// A blank page has no proposals and no work. It is cheap to revisit, so
		// no hash is stored for it.
		return
	}

	previous, ok, err := p.store.PageHash(ctx, run.fileID, pageID)
	if err != nil {
		p.pageFailure(ctx, run.fileID, pageID, page.Index, "read page hash", err)
		return
	}
	if ok {
		processedText, err := p.store.PageText(ctx, run.fileID, pageID)
		if err != nil {
			p.pageFailure(ctx, run.fileID, pageID, page.Index, "read page text", err)
			return
		}
		if previous == hash {
			// Rows written before page text was stored have none; fill it in
			// so a later re-read of the handwriting can be compared.
			if processedText == "" {
				if err := p.store.SetPageText(ctx, run.fileID, pageID, page.Text); err != nil {
					p.log.Warn("could not store page text", "file_id", run.fileID, "page", page.Index+1, "error", err)
				}
			}
			return
		}
		if processedText != "" && !pageChanged(processedText, page.Text) {
			p.log.Info("page text differs only by how the handwriting was read; not processing again",
				"file_id", run.fileID, "page", page.Index+1)
			return
		}
	}

	summaries, err := p.store.PageItemSummaries(ctx, run.fileID, pageID)
	if err != nil {
		p.pageFailure(ctx, run.fileID, pageID, page.Index, "read page items", err)
		return
	}
	items, err := p.store.ItemsByPage(ctx, run.fileID, pageID)
	if err != nil {
		p.pageFailure(ctx, run.fileID, pageID, page.Index, "read page items", err)
		return
	}

	today := p.today()
	result, err := infer.Extract(ctx, p.llm, infer.Request{
		PageText: page.Text,
		Today:    today,
		Loc:      p.loc,
		Existing: existingItems(summaries),
		Notebook: notebookName(run.filePath),
		Groups:   taskGroupTitles(run.taskGroups),
	})
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		p.pageFailure(ctx, run.fileID, pageID, page.Index, "extract", err)
		return
	}
	p.log.Info("page extracted",
		"file_id", run.fileID, "page", page.Index+1, "today", today.Format("2006-01-02"),
		"text_chars", len(page.Text), "items", len(result.Items), "rejected", len(result.Rejected))
	p.log.Debug("page extraction input and output",
		"file_id", run.fileID, "page", page.Index+1, "page_text", page.Text, "model_reply", result.Reply)
	for _, rejected := range result.Rejected {
		p.log.Info("extracted item rejected",
			"file_id", run.fileID, "page", page.Index+1, "reason", rejected.Reason)
		if err := p.store.LogAction(ctx, "rejected", pageRef(run.fileID, pageID), rejected.Reason); err != nil {
			p.log.Warn("could not record rejected item", "file_id", run.fileID, "error", err)
		}
	}

	pr := &pageRun{
		fileID:   run.fileID,
		pageID:   pageID,
		pageGUID: strings.TrimSpace(page.ID),
		page:     page.Index + 1,
		text:     page.Text,
		seen:     map[string]bool{},
	}
	failed := false
	for _, item := range result.Items {
		if ctx.Err() != nil {
			return
		}
		if err := p.handleItem(ctx, item, items, today, run, pr); err != nil {
			if ctx.Err() != nil {
				return
			}
			p.pageFailure(ctx, run.fileID, pageID, page.Index, "write", err)
			failed = true
			break
		}
	}
	if ctx.Err() != nil {
		return
	}
	pr.success = !failed
	if err := p.persistPage(ctx, pr, hash); err != nil {
		if ctx.Err() != nil {
			return
		}
		p.log.Error("page state could not be saved",
			"file_id", run.fileID, "page", page.Index+1, "error", err)
	}
}

func (p *Pipeline) handleItem(
	ctx context.Context,
	item infer.Item,
	existing []state.Item,
	today time.Time,
	run *fileRun,
	pr *pageRun,
) error {
	id, stored := itemIdentity(run.fileID, pr.pageID, item, existing)
	if pr.seen[id] {
		// Two extracted lines resolving to the same identity are one item; a
		// second external write would duplicate it.
		p.logItem(run, pr, item, "duplicate", "another extracted item has the same identity")
		return nil
	}
	pr.seen[id] = true
	if stored != nil && stored.Status == state.ItemStatusWritten &&
		normalizeText(stored.Quote) == normalizeText(item.Quote) {
		// The same line is already written. Reading it again against a later
		// today would move "tomorrow" a day on and rewrite the task or event.
		p.logItem(run, pr, item, "unchanged", "this line was already written")
		return nil
	}
	payload, payloadHash, err := itemPayload(item, today)
	if err != nil {
		return fmt.Errorf("encode item %q: %w", id, err)
	}

	switch reason := p.proposalReason(item, run); {
	case reason != "":
		row := p.itemRow(item, id, pr, state.ItemStatusProposed, payload, stored)
		pr.rows = append(pr.rows, row)
		prop := newProposal(item, id, pr.page, payloadHash)
		prop.HeldBack = reason
		run.proposals = append(run.proposals, prop)
		p.logItem(run, pr, item, "proposed", reason)
		return nil
	case item.Kind == state.ItemKindTask:
		row, err := p.handleTask(ctx, item, id, payload, stored, pr, run)
		if err != nil {
			return err
		}
		pr.rows = append(pr.rows, row)
		p.logItem(run, pr, item, "synced", "")
		return nil
	case item.Kind == state.ItemKindEvent:
		row, skipped, err := p.handleEvent(ctx, item, id, payload, stored, pr, run)
		if err != nil {
			return err
		}
		if skipped {
			p.logItem(run, pr, item, "skipped", "calendar event changed outside the bridge")
			return nil
		}
		pr.rows = append(pr.rows, row)
		p.logItem(run, pr, item, "synced", "")
		return nil
	default:
		return fmt.Errorf("item %q has unsupported kind %q", id, item.Kind)
	}
}

// logItem records what happened to one extracted item. It never includes page
// text, so it is safe at info level; the model's reason and quote are logged
// at debug level.
func (p *Pipeline) logItem(run *fileRun, pr *pageRun, item infer.Item, outcome, why string) {
	attrs := []any{
		"file_id", run.fileID, "page", pr.page, "kind", item.Kind,
		"confidence", item.Confidence, "outcome", outcome,
	}
	if why != "" {
		attrs = append(attrs, "why", why)
	}
	switch {
	case item.Kind == state.ItemKindEvent && !item.Start.IsZero():
		attrs = append(attrs, "when", item.Start.In(p.loc).Format("2006-01-02 15:04 MST"), "all_day", item.AllDay)
	case item.Due != nil:
		attrs = append(attrs, "when", item.Due.In(p.loc).Format("2006-01-02 15:04 MST"))
	}
	p.log.Info("extracted item handled", attrs...)
	p.log.Debug("extracted item detail",
		"file_id", run.fileID, "page", pr.page, "text", item.Text, "quote", item.Quote, "model_reason", item.Reason)
}

// proposalReason reports why an item must stay local, or "" when it should be
// written.
func (p *Pipeline) proposalReason(item infer.Item, run *fileRun) string {
	switch {
	case item.Confidence < p.minConfidence:
		return fmt.Sprintf("confidence %.2f is below the %.2f threshold", item.Confidence, p.minConfidence)
	case item.Kind == state.ItemKindEvent && p.calendar == nil:
		return "calendar is not configured"
	case run.external >= maxExternalWrites:
		if !run.capHit {
			run.capHit = true
			p.log.Error("external write limit reached; remaining items are proposed",
				"file_id", run.fileID, "limit", maxExternalWrites)
		}
		return "external write limit reached"
	default:
		return ""
	}
}

func (p *Pipeline) handleTask(
	ctx context.Context,
	item infer.Item,
	id, payload string,
	stored *state.Item,
	pr *pageRun,
	run *fileRun,
) (state.Item, error) {
	row := p.itemRow(item, id, pr, state.ItemStatusWritten, payload, stored)
	detail := itemDetail(item)
	due := int64(0)
	if item.Due != nil {
		due = item.Due.UnixMilli()
	}

	if stored != nil && stored.OPCTaskID != "" {
		task, found, err := p.lookupTask(ctx, stored.OPCTaskID, run)
		if err != nil {
			return state.Item{}, err
		}
		if !found {
			p.log.Warn("OPC task no longer exists; leaving the item alone",
				"file_id", run.fileID, "item_id", id, "opc_task_id", stored.OPCTaskID)
			return row, nil
		}
		if strings.EqualFold(strings.TrimSpace(task.Status), "completed") {
			p.log.Info("OPC task is completed; leaving it alone",
				"file_id", run.fileID, "item_id", id, "opc_task_id", stored.OPCTaskID)
			return row, nil
		}

		update := opc.TaskUpdate{ID: stored.OPCTaskID, Reason: "supernote-bridge"}
		changed := false
		if task.Title != item.Text {
			title := item.Text
			update.Title = &title
			changed = true
		}
		if task.Detail != detail {
			value := detail
			update.Detail = &value
			changed = true
		}
		if task.DueTime != due {
			value := due
			update.DueTime = &value
			changed = true
		}
		// Backfill link fields an older bridge task is missing. OPC merges
		// linked_* updates into the existing link, so fields that are already
		// present are left untouched.
		if task.LinkFileID == "" && run.fileID != "" {
			value := run.fileID
			update.LinkedFileID = &value
			changed = true
		}
		if task.LinkFilePath == "" && run.filePath != "" {
			value := run.filePath
			update.LinkedFilePath = &value
			changed = true
		}
		if task.LinkPageID == "" && pr.pageGUID != "" {
			value := pr.pageGUID
			update.LinkedPageID = &value
			changed = true
		}
		if task.LinkPage == 0 && pr.page > 0 {
			value := pr.page
			update.LinkedPageNumber = &value
			changed = true
		}
		if !changed {
			return row, nil
		}
		if err := p.opc.UpdateTask(ctx, update); err != nil {
			return state.Item{}, fmt.Errorf("update OPC task %q: %w", stored.OPCTaskID, err)
		}
		run.external++
		pr.actions = append(pr.actions, action{
			kind: "task_updated", ref: id, detail: stored.OPCTaskID,
		})
		return row, nil
	}

	created, err := p.opc.CreateTask(ctx, opc.NewTask{
		Title:          item.Text,
		Detail:         detail,
		GroupID:        taskGroupID(item.Group, run.taskGroups),
		Reason:         "supernote-bridge",
		DueTime:        due,
		LinkedFileID:   run.fileID,
		LinkedFilePath: run.filePath,
		LinkedPageID:   pr.pageGUID,
		LinkedPage:     pr.page,
	})
	if err != nil {
		return state.Item{}, fmt.Errorf("create OPC task for item %q: %w", id, err)
	}
	run.external++
	row.OPCTaskID = created.ID
	if created.ID == "" {
		p.log.Warn("OPC returned a task without an ID", "file_id", run.fileID, "item_id", id)
	}
	pr.actions = append(pr.actions, action{
		kind: "task_created", ref: id, detail: created.ID,
	})
	return row, nil
}

func (p *Pipeline) handleEvent(
	ctx context.Context,
	item infer.Item,
	id, payload string,
	stored *state.Item,
	pr *pageRun,
	run *fileRun,
) (state.Item, bool, error) {
	row := p.itemRow(item, id, pr, state.ItemStatusWritten, payload, stored)
	uid := eventUID(id)
	end := item.End
	if end.IsZero() {
		if item.AllDay {
			end = item.Start
		} else {
			end = item.Start.Add(time.Hour)
		}
	}

	var mapping state.EventMap
	hasMapping := false
	found, err := p.store.EventMapByItem(ctx, id)
	switch {
	case err == nil:
		mapping = found
		hasMapping = true
	case errors.Is(err, state.ErrNotFound):
	default:
		return state.Item{}, false, fmt.Errorf("read event map for item %q: %w", id, err)
	}

	ifMatch := ""
	if hasMapping {
		ifMatch = mapping.ETag
	}
	href, etag, err := p.calendar.PutEvent(ctx, caldav.Event{
		UID:         uid,
		Summary:     item.Text,
		Description: itemDetail(item),
		Location:    item.Location,
		Start:       item.Start,
		End:         end,
		AllDay:      item.AllDay,
	}, ifMatch)
	if errors.Is(err, caldav.ErrPreconditionFailed) {
		p.log.Warn("calendar event changed outside the bridge; skipping this run",
			"file_id", run.fileID, "item_id", id, "caldav_uid", uid)
		return state.Item{}, true, nil
	}
	if err != nil {
		return state.Item{}, false, fmt.Errorf("write calendar event for item %q: %w", id, err)
	}

	run.external++
	row.CalDAVUID = uid
	pr.maps = append(pr.maps, state.EventMap{
		ItemID:    id,
		CalDAVUID: uid,
		Href:      href,
		ETag:      etag,
	})
	kind := "event_created"
	if hasMapping {
		kind = "event_updated"
	}
	pr.actions = append(pr.actions, action{kind: kind, ref: id, detail: href})
	return row, false, nil
}

// loadTaskState fetches every OPC task and task group once per notebook run.
// It is called before extraction so the model can see the group titles, and
// reused for task lookups so a run never calls list_tasks per item.
func (p *Pipeline) loadTaskState(ctx context.Context, run *fileRun) error {
	if !run.tasksLoaded {
		run.tasks, run.taskGroups, run.tasksErr = p.opc.ListTasks(ctx, true)
		run.tasksLoaded = true
	}
	return run.tasksErr
}

func (p *Pipeline) lookupTask(ctx context.Context, id string, run *fileRun) (opc.Task, bool, error) {
	if err := p.loadTaskState(ctx, run); err != nil {
		return opc.Task{}, false, fmt.Errorf("list OPC tasks: %w", err)
	}
	for _, task := range run.tasks {
		if task.ID == id {
			return task, true, nil
		}
	}
	return opc.Task{}, false, nil
}

func (p *Pipeline) itemRow(
	item infer.Item,
	id string,
	pr *pageRun,
	status, payload string,
	stored *state.Item,
) state.Item {
	row := state.Item{
		ID:         id,
		FileID:     pr.fileID,
		PageID:     pr.pageID,
		Kind:       item.Kind,
		Text:       item.Text,
		Quote:      item.Quote,
		Confidence: item.Confidence,
		Payload:    payload,
		Status:     status,
	}
	if stored != nil {
		row.OPCTaskID = stored.OPCTaskID
		row.CalDAVUID = stored.CalDAVUID
	}
	return row
}

// persistPage stores a page's item rows, event mappings and actions, and sets
// the page hash when every item succeeded. Everything happens in one
// transaction so the hash never runs ahead of the state it describes.
func (p *Pipeline) persistPage(ctx context.Context, pr *pageRun, hash string) error {
	if !pr.success && len(pr.rows) == 0 && len(pr.maps) == 0 && len(pr.actions) == 0 {
		return nil
	}
	return p.store.Tx(ctx, func(tx *state.Tx) error {
		for i := range pr.rows {
			if err := tx.UpsertItem(ctx, pr.rows[i]); err != nil {
				return err
			}
		}
		for i := range pr.maps {
			if err := tx.UpsertEventMap(ctx, pr.maps[i]); err != nil {
				return err
			}
		}
		for _, a := range pr.actions {
			if err := tx.LogAction(ctx, a.kind, a.ref, a.detail); err != nil {
				return err
			}
		}
		if pr.success {
			if err := tx.SetPageHash(ctx, pr.fileID, pr.pageID, hash); err != nil {
				return err
			}
			return tx.SetPageText(ctx, pr.fileID, pr.pageID, pr.text)
		}
		return nil
	})
}

func (p *Pipeline) pageFailure(ctx context.Context, fileID, pageID string, index int, stage string, err error) {
	if ctx.Err() != nil {
		return
	}
	p.log.Error("page processing failed",
		"file_id", fileID, "page", index+1, "stage", stage, "error", err)
	if logErr := p.store.LogAction(ctx, "page_failed", pageRef(fileID, pageID), stage); logErr != nil {
		p.log.Warn("could not record page failure", "file_id", fileID, "error", logErr)
	}
}

// today is the current date in the owner's timezone. Relative dates on a page
// ("tomorrow", "Thursday") resolve from it, not from the page's own date: a
// page is started on one day and written on over several, so the page date
// can be days older than the line being read.
func (p *Pipeline) today() time.Time {
	now := p.now().In(p.loc)
	return time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, p.loc)
}

func existingItems(summaries []state.ItemSummary) []infer.Existing {
	existing := make([]infer.Existing, 0, len(summaries))
	for _, summary := range summaries {
		existing = append(existing, infer.Existing{
			ID:   summary.ID,
			Kind: summary.Kind,
			Text: summary.Text,
		})
	}
	return existing
}

// opcNotebookPath returns the notebook path in the form OPC's list_files
// reports it: relative to OPC storage, with one leading slash. OPC stores a
// linked_file_path verbatim; the device's own /storage/emulated/0 prefix is not
// OPC's path namespace.
func opcNotebookPath(filePath string) string {
	filePath = strings.TrimSpace(filePath)
	if filePath == "" || strings.HasPrefix(filePath, "/") {
		return filePath
	}
	return "/" + filePath
}

func taskGroupTitles(groups []opc.TaskGroup) []string {
	titles := make([]string, 0, len(groups))
	for _, group := range groups {
		if title := strings.TrimSpace(group.Title); title != "" {
			titles = append(titles, title)
		}
	}
	return titles
}

// taskGroupID maps a model-chosen group title to OPC's group ID. An unknown or
// empty title leaves the task ungrouped.
func taskGroupID(title string, groups []opc.TaskGroup) string {
	title = strings.TrimSpace(title)
	if title == "" {
		return ""
	}
	for _, group := range groups {
		if strings.EqualFold(strings.TrimSpace(group.Title), title) {
			return group.ID
		}
	}
	return ""
}

// itemIdentity reuses the item an extraction matched, or derives a stable ID
// from the page and normalised quote. A model that does not set Matches still
// upserts the same row for an unchanged quote.
func itemIdentity(fileID, pageID string, item infer.Item, existing []state.Item) (string, *state.Item) {
	if match := strings.TrimSpace(item.Matches); match != "" {
		for i := range existing {
			if existing[i].ID == match {
				return existing[i].ID, &existing[i]
			}
		}
	}
	id := stableItemID(fileID, pageID, item.Kind, item.Quote)
	for i := range existing {
		if existing[i].ID == id {
			return id, &existing[i]
		}
	}
	return id, nil
}

func stableItemID(fileID, pageID, kind, quote string) string {
	sum := sha256.Sum256([]byte(strings.Join([]string{
		fileID, pageID, kind, normalizeText(quote),
	}, "|")))
	return hex.EncodeToString(sum[:])
}

func eventUID(itemID string) string {
	return "supernote-" + itemID + "@supernote"
}

func pageIdentity(page opc.Page) string {
	if id := strings.TrimSpace(page.ID); id != "" {
		return id
	}
	return fmt.Sprintf("index-%d", page.Index)
}

func pageRef(fileID, pageID string) string {
	return fileID + "/" + pageID
}

func textHash(text string) string {
	normalized := normalizeText(text)
	if normalized == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(normalized))
	return hex.EncodeToString(sum[:])
}

// normalizeText trims and collapses every run of whitespace to one space.
func normalizeText(text string) string {
	return strings.Join(strings.Fields(text), " ")
}

// itemDetail is the notes text for a task or event: only the model's own
// detail. The handwritten quote stays in the state database; echoing OCR text
// such as "• Go to Aldi tomorrow" under the title only adds noise.
func itemDetail(item infer.Item) string {
	return strings.TrimSpace(item.Detail)
}

// payloadItem is the JSON stored in state.Item.Payload. It is also the basis
// of the outbox's unchanged-content check.
type payloadItem struct {
	Kind       string     `json:"kind"`
	Text       string     `json:"text"`
	Detail     string     `json:"detail,omitempty"`
	Quote      string     `json:"quote"`
	Confidence float64    `json:"confidence"`
	Matches    string     `json:"matches,omitempty"`
	Due        *time.Time `json:"due,omitempty"`
	DueHasTime bool       `json:"due_has_time,omitempty"`
	Start      *time.Time `json:"start,omitempty"`
	End        *time.Time `json:"end,omitempty"`
	AllDay     bool       `json:"all_day,omitempty"`
	Location   string     `json:"location,omitempty"`
	ReadDate   string     `json:"read_date,omitempty"`
}

func itemPayload(item infer.Item, today time.Time) (payload, hash string, err error) {
	stored := payloadItem{
		Kind:       item.Kind,
		Text:       item.Text,
		Detail:     item.Detail,
		Quote:      item.Quote,
		Confidence: item.Confidence,
		Matches:    item.Matches,
		Due:        item.Due,
		DueHasTime: item.DueHasTime,
		Start:      timePointer(item.Start),
		End:        timePointer(item.End),
		AllDay:     item.AllDay,
		Location:   item.Location,
		ReadDate:   today.Format("2006-01-02"),
	}
	encoded, err := json.Marshal(stored)
	if err != nil {
		return "", "", err
	}

	// The outbox fingerprint describes the proposal a person sees, not the
	// model's identity hint or the date it was read, so a re-extraction that now
	// matches the stored item does not show the same proposal again.
	fingerprint := stored
	fingerprint.Matches = ""
	fingerprint.ReadDate = ""
	encodedFingerprint, err := json.Marshal(fingerprint)
	if err != nil {
		return "", "", err
	}
	sum := sha256.Sum256(encodedFingerprint)
	return string(encoded), hex.EncodeToString(sum[:]), nil
}

func timePointer(value time.Time) *time.Time {
	if value.IsZero() {
		return nil
	}
	return &value
}
