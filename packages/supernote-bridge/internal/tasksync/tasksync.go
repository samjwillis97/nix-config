// Package tasksync runs one reconciliation pass between Supernote To-Do tasks
// in Open Private Cloud (OPC) and a CalDAV VTODO task list such as Fastmail's,
// which Apple Reminders reads.
//
// The OPC task is the source of truth for title, description, and due time.
// Only completion state flows back from the task list: a VTODO completed in
// Reminders completes the OPC task, and a VTODO reopened in Reminders reopens
// an OPC task that the bridge has not seen change since the previous pass.
// Title, description, and due edits made in Reminders are ignored and are
// overwritten from OPC the next time the OPC task changes.
//
// VTODOs without a stored mapping, such as tasks created by hand in Reminders,
// are left alone: the sync never deletes or imports them. A completed OPC task
// that has never been mapped is not created remotely.
//
// The pass is idempotent. It fetches the OPC tasks and VTODOs before writing
// anything, stores each mapping only after its external write succeeds, and
// skips an individual write when another writer changed the VTODO first.
package tasksync

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/caldav"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

const (
	// MaxDeletions bounds one unattended pass's VTODO deletions. A larger
	// batch looks like a bad OPC listing rather than a user clearing many
	// tasks, so Run skips the deletions and reports them in Result. An
	// operator can approve a larger batch with RunWithDeletionLimit.
	MaxDeletions = 5

	uidPrefix = "supernote-task-"
	uidSuffix = "@supernote"
)

// OPC is the part of the OPC client the sync uses.
type OPC interface {
	ListTasks(ctx context.Context, includeCompleted bool) ([]opc.Task, []opc.TaskGroup, error)
	UpdateTask(ctx context.Context, u opc.TaskUpdate) error
	// NotebookNames maps notebook file IDs to file names, for the page line in a
	// reminder.
	NotebookNames(ctx context.Context) (map[string]string, error)
}

// TaskList is the CalDAV VTODO collection the sync keeps in step with OPC.
// Put with an empty ifMatch creates the object only when it does not exist;
// a non-empty ifMatch requires the current ETag to match. A stale precondition
// is reported as caldav.ErrPreconditionFailed.
type TaskList interface {
	List(ctx context.Context) ([]caldav.Object, error)
	Put(ctx context.Context, uid, data, ifMatch string) (etag string, err error)
	Delete(ctx context.Context, href, ifMatch string) error
}

var (
	_ OPC      = (*opc.Client)(nil)
	_ TaskList = (*caldavTaskList)(nil)
)

// Options configures a Syncer. OPC, List, and Store are required. Loc decides
// when an OPC due time is exactly midnight and therefore becomes an all-day
// due date; it defaults to UTC.
type Options struct {
	OPC    OPC
	List   TaskList
	Store  *state.Store
	Loc    *time.Location
	Now    func() time.Time
	Logger *slog.Logger
}

// Result counts one pass's actions.
type Result struct {
	CreatedRemote  int
	UpdatedRemote  int
	DeletedRemote  int
	CompletedLocal int
	ReopenedLocal  int
	Skipped        int
	// SkippedDeletions counts pending VTODO deletions left for a later pass
	// because they exceeded the pass's deletion limit.
	SkippedDeletions int
}

// Syncer runs reconciliation passes. Run is serialized with a mutex; create
// one Syncer and call Run from the poll timer.
type Syncer struct {
	opc   OPC
	list  TaskList
	store *state.Store
	loc   *time.Location
	now   func() time.Time
	log   *slog.Logger

	// names caches notebook file names by file ID. It is refreshed only when a
	// task links to a notebook that is not in it, so a pass without new
	// notebooks makes no extra OPC call.
	names map[string]string

	mu sync.Mutex
}

// New creates a Syncer.
func New(opts Options) *Syncer {
	s := &Syncer{
		opc:   opts.OPC,
		list:  opts.List,
		store: opts.Store,
		loc:   opts.Loc,
		now:   opts.Now,
		log:   opts.Logger,
	}
	if s.loc == nil {
		s.loc = time.UTC
	}
	if s.now == nil {
		s.now = time.Now
	}
	if s.log == nil {
		s.log = slog.Default()
	}
	return s
}

// Run performs one full reconciliation pass with MaxDeletions. When more
// mapped VTODOs are pending deletion than that, it logs an error, reports the
// count in Result.SkippedDeletions, and skips only the deletions so the rest of
// the pass still runs. A fetch failure returns before any write. External
// failures are logged at error level and returned; a stale ETag conflict is not
// an error and is retried on the next pass.
func (s *Syncer) Run(ctx context.Context) (Result, error) {
	return s.run(ctx, MaxDeletions, false)
}

// RunWithDeletionLimit performs one pass with an explicit deletion limit, for
// an operator-approved batch. If more deletions are pending than limit, it
// returns an error before any write. Use PendingDeletions to see the count
// before calling it.
func (s *Syncer) RunWithDeletionLimit(ctx context.Context, limit int) (Result, error) {
	if limit < 0 {
		return Result{}, fmt.Errorf("tasksync: deletion limit must not be negative, got %d", limit)
	}
	return s.run(ctx, limit, true)
}

// PendingDeletions returns the mappings whose OPC task no longer exists, in
// OPC task ID order, without changing anything. It is the dry-run view used
// before approving a deletion batch.
func (s *Syncer) PendingDeletions(ctx context.Context) ([]state.TaskMap, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.validateSource(); err != nil {
		return nil, err
	}
	tasks, _, err := s.opc.ListTasks(ctx, true)
	if err != nil {
		return nil, fmt.Errorf("tasksync: list OPC tasks: %w", err)
	}
	mappings, err := s.store.ListTaskMaps(ctx)
	if err != nil {
		return nil, fmt.Errorf("tasksync: list task mappings: %w", err)
	}
	local := make(map[string]opc.Task, len(tasks))
	for _, task := range tasks {
		local[task.ID] = task
	}
	return pendingDeletions(local, mappings), nil
}

func (s *Syncer) run(ctx context.Context, limit int, approved bool) (Result, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var result Result
	if err := s.validateSource(); err != nil {
		return result, err
	}
	if s.list == nil {
		return result, errors.New("tasksync: task list is nil")
	}

	tasks, _, err := s.opc.ListTasks(ctx, true)
	if err != nil {
		return result, fmt.Errorf("tasksync: list OPC tasks: %w", err)
	}
	s.refreshNotebookNames(ctx, tasks)
	objects, err := s.list.List(ctx)
	if err != nil {
		return result, fmt.Errorf("tasksync: list VTODOs: %w", err)
	}
	mappings, err := s.store.ListTaskMaps(ctx)
	if err != nil {
		return result, fmt.Errorf("tasksync: list task mappings: %w", err)
	}

	local := make(map[string]opc.Task, len(tasks))
	for _, task := range tasks {
		local[task.ID] = task
	}
	remote := s.remoteObjects(objects)

	deletions := pendingDeletions(local, mappings)
	if len(deletions) > limit {
		result.SkippedDeletions = len(deletions)
		if approved {
			return result, fmt.Errorf(
				"tasksync: %d VTODOs are pending deletion but only %d were approved; rerun with --confirm-deletions %d after checking the pending list",
				len(deletions), limit, len(deletions))
		}
		s.log.Error("tasksync: pending VTODO deletions exceed the limit; skipping deletions for this pass",
			"deletions", len(deletions), "limit", limit)
	} else if err := s.deleteVTODOs(ctx, deletions, &result); err != nil {
		return result, err
	}

	for _, mapping := range mappings {
		task, ok := local[mapping.OPCTaskID]
		if !ok {
			continue // handled as a deletion, or deliberately skipped, above
		}
		if err := s.syncMapped(ctx, mapping, task, remote, &result); err != nil {
			return result, err
		}
	}

	if err := s.createMissing(ctx, tasks, mappings, remote, &result); err != nil {
		return result, err
	}
	return result, nil
}

func (s *Syncer) validateSource() error {
	switch {
	case s.opc == nil:
		return errors.New("tasksync: OPC source is nil")
	case s.store == nil:
		return errors.New("tasksync: state store is nil")
	}
	return nil
}

// pendingDeletions returns mappings with no matching OPC task. ListTaskMaps
// orders mappings by OPC task ID, so the result is deterministic.
func pendingDeletions(local map[string]opc.Task, mappings []state.TaskMap) []state.TaskMap {
	var deletions []state.TaskMap
	for _, mapping := range mappings {
		if _, ok := local[mapping.OPCTaskID]; !ok {
			deletions = append(deletions, mapping)
		}
	}
	return deletions
}

// remoteObject is one listed VTODO with its parsed form.
type remoteObject struct {
	object caldav.Object
	todo   caldav.Todo
}

// remoteIndex is the fetched VTODO list indexed by UID.
type remoteIndex struct {
	byUID  map[string]remoteObject
	failed map[string]error // href -> parse error
}

// remoteObjects indexes the VTODO list by UID. Objects that cannot be parsed
// are remembered by href but not reported here: an unmapped VTODO belongs to
// someone else, and only a mapping that points at a broken object is a failure
// worth logging.
func (s *Syncer) remoteObjects(objects []caldav.Object) remoteIndex {
	index := remoteIndex{
		byUID:  make(map[string]remoteObject, len(objects)),
		failed: make(map[string]error),
	}
	for _, object := range objects {
		todo, err := caldav.ParseTodo(object.Data)
		if err != nil {
			index.failed[object.Href] = err
			continue
		}
		if todo.UID == "" {
			index.failed[object.Href] = errors.New("VTODO has no UID")
			continue
		}
		index.byUID[todo.UID] = remoteObject{object: object, todo: todo}
	}
	return index
}

// syncMapped handles a mapping whose OPC task still exists.
func (s *Syncer) syncMapped(ctx context.Context, mapping state.TaskMap, task opc.Task, remote remoteIndex, result *Result) error {
	obj, ok := remote.byUID[mapping.CalDAVUID]
	if !ok {
		if err, broken := remote.failed[mapping.Href]; broken {
			s.log.Error("tasksync: parse mapped VTODO", "task_id", mapping.OPCTaskID, "href", mapping.Href, "error", err)
			return nil
		}
		// The task list was fetched successfully, so the mapped VTODO is
		// gone. Recreating it would resurrect an object the owner may have
		// deleted in Reminders; leave the mapping for a later pass instead.
		s.log.Info("tasksync: mapped VTODO is missing from the task list; leaving the mapping",
			"task_id", mapping.OPCTaskID, "uid", mapping.CalDAVUID)
		return nil
	}

	opcChanged := formatUpdateTime(task.UpdateTime) != mapping.OPCUpdateTime
	remoteChanged := obj.object.ETag != mapping.ETag
	if !opcChanged && !remoteChanged {
		return nil
	}
	if !opcChanged {
		return s.applyRemoteStatus(ctx, mapping, task, obj, result)
	}
	if !remoteChanged {
		return s.pushOPC(ctx, mapping, task, obj, result)
	}
	return s.pushBothChanged(ctx, mapping, task, obj, result)
}

// applyRemoteStatus applies a remote change when the OPC task did not change.
// Only completion state flows back; title, description, and due edits are
// acknowledged by storing the new ETag but are otherwise ignored.
func (s *Syncer) applyRemoteStatus(ctx context.Context, mapping state.TaskMap, task opc.Task, obj remoteObject, result *Result) error {
	status := task.Status
	action := ""

	switch {
	case obj.todo.Status == "COMPLETED" && isOpen(task):
		if err := s.updateStatus(ctx, task.ID, "completed", "completed in Reminders"); err != nil {
			return err
		}
		result.CompletedLocal++
		status = "completed"
		action = "task.complete"
	case obj.todo.Status == "NEEDS-ACTION" && !isOpen(task):
		if err := s.updateStatus(ctx, task.ID, "needsAction", "reopened in Reminders"); err != nil {
			return err
		}
		result.ReopenedLocal++
		status = "needsAction"
		action = "task.reopen"
	}

	return s.saveMapping(ctx, s.updatedMapping(mapping, task, obj.object.ETag, status), action)
}

// pushOPC writes an OPC-side change to the VTODO using the ETag stored with
// the mapping.
func (s *Syncer) pushOPC(ctx context.Context, mapping state.TaskMap, task opc.Task, obj remoteObject, result *Result) error {
	status := "needsAction"
	if !isOpen(task) {
		status = "completed"
	}
	completed := s.completedTime(task, obj.todo.Completed, status == "completed")
	ifMatch := mapping.ETag
	if ifMatch == "" {
		ifMatch = obj.object.ETag
	}
	return s.pushRemote(ctx, mapping, task, obj, status, completed, ifMatch, "task.update", false, result)
}

// pushBothChanged handles a pass where both sides changed. Completion wins on
// either side; every other field comes from OPC. The push uses the ETag seen
// in this pass because the remote change is being acknowledged here.
func (s *Syncer) pushBothChanged(ctx context.Context, mapping state.TaskMap, task opc.Task, obj remoteObject, result *Result) error {
	remoteCompleted := obj.todo.Status == "COMPLETED"
	finalCompleted := remoteCompleted || !isOpen(task)

	completedLocally := false
	if remoteCompleted && isOpen(task) {
		if err := s.updateStatus(ctx, task.ID, "completed", "completed in Reminders"); err != nil {
			return err
		}
		completedLocally = true
		result.CompletedLocal++
	}

	status := "needsAction"
	if finalCompleted {
		status = "completed"
	}
	completed := s.completedTime(task, obj.todo.Completed, finalCompleted)
	action := "task.update"
	if completedLocally {
		action = "task.complete"
	}
	return s.pushRemote(ctx, mapping, task, obj, status, completed, obj.object.ETag, action, completedLocally, result)
}

// pushRemote writes the desired VTODO when it differs from what is there. A
// stale If-Match skips the object without touching its mapping so the next
// pass can retry. logWhenUnchanged records an OPC completion that already
// happened in this pass even when no VTODO write is needed.
func (s *Syncer) pushRemote(
	ctx context.Context,
	mapping state.TaskMap,
	task opc.Task,
	obj remoteObject,
	status string,
	completed *time.Time,
	ifMatch string,
	action string,
	logWhenUnchanged bool,
	result *Result,
) error {
	want := s.buildTodo(task, status, completed)
	if todoMatches(obj.todo, want) {
		kind := ""
		if logWhenUnchanged {
			kind = action
		}
		return s.saveMapping(ctx, s.updatedMapping(mapping, task, obj.object.ETag, status), kind)
	}

	etag, err := s.list.Put(ctx, mapping.CalDAVUID, caldav.BuildTodo(want), ifMatch)
	if errors.Is(err, caldav.ErrPreconditionFailed) {
		s.log.Info("tasksync: VTODO changed while syncing; retrying next pass",
			"task_id", task.ID, "uid", mapping.CalDAVUID)
		return nil
	}
	if errors.Is(err, caldav.ErrNotFound) {
		s.log.Info("tasksync: VTODO was deleted while syncing; leaving the mapping for a later pass",
			"task_id", task.ID, "uid", mapping.CalDAVUID)
		return nil
	}
	if err != nil {
		s.log.Error("tasksync: update VTODO", "task_id", task.ID, "uid", mapping.CalDAVUID, "error", err)
		return fmt.Errorf("tasksync: update VTODO for OPC task %q: %w", task.ID, err)
	}

	result.UpdatedRemote++
	s.log.Info("tasksync: updated VTODO", "task_id", task.ID, "uid", mapping.CalDAVUID)
	return s.saveMapping(ctx, s.updatedMapping(mapping, task, etag, status), action)
}

// createMissing creates VTODOs for open OPC tasks that have no mapping yet.
// Completed tasks without a mapping are skipped, and an existing VTODO with
// the expected UID is adopted rather than overwritten.
func (s *Syncer) createMissing(ctx context.Context, tasks []opc.Task, mappings []state.TaskMap, remote remoteIndex, result *Result) error {
	mapped := make(map[string]struct{}, len(mappings))
	for _, mapping := range mappings {
		mapped[mapping.OPCTaskID] = struct{}{}
	}

	for _, task := range tasks {
		if task.ID == "" {
			s.log.Error("tasksync: OPC task has no ID")
			result.Skipped++
			continue
		}
		if _, ok := mapped[task.ID]; ok {
			continue
		}
		if !isOpen(task) {
			result.Skipped++
			s.log.Debug("tasksync: skipping completed OPC task with no VTODO mapping",
				"task_id", task.ID, "title", task.Title)
			continue
		}

		uid := todoUID(task.ID)
		want := s.buildTodo(task, "needsAction", nil)
		etag, err := s.list.Put(ctx, uid, caldav.BuildTodo(want), "")
		if errors.Is(err, caldav.ErrPreconditionFailed) {
			existing, ok := remote.byUID[uid]
			if !ok {
				s.log.Error("tasksync: VTODO already exists but was not in the task list",
					"task_id", task.ID, "uid", uid)
				continue
			}
			mapping := s.newMapping(task, existing.object.Href, existing.object.ETag, task.Status)
			if err := s.saveMapping(ctx, mapping, "task.adopt"); err != nil {
				return err
			}
			mapped[task.ID] = struct{}{}
			s.log.Info("tasksync: adopted existing VTODO", "task_id", task.ID, "uid", uid)
			continue
		}
		if err != nil {
			s.log.Error("tasksync: create VTODO", "task_id", task.ID, "uid", uid, "error", err)
			return fmt.Errorf("tasksync: create VTODO for OPC task %q: %w", task.ID, err)
		}

		result.CreatedRemote++
		mapped[task.ID] = struct{}{}
		s.log.Info("tasksync: created VTODO", "task_id", task.ID, "uid", uid)
		mapping := s.newMapping(task, s.hrefFor(uid), etag, task.Status)
		if err := s.saveMapping(ctx, mapping, "task.create"); err != nil {
			return err
		}
	}
	return nil
}

// deleteVTODOs removes the VTODOs and mappings for tasks that no longer exist
// in OPC. The caller has already enforced maxDeletions.
func (s *Syncer) deleteVTODOs(ctx context.Context, mappings []state.TaskMap, result *Result) error {
	for _, mapping := range mappings {
		href := mapping.Href
		if href == "" {
			href = s.hrefFor(mapping.CalDAVUID)
		}
		err := s.list.Delete(ctx, href, mapping.ETag)
		switch {
		case errors.Is(err, caldav.ErrNotFound):
			// The object is already gone; remove its stale mapping.
		case errors.Is(err, caldav.ErrPreconditionFailed):
			s.log.Info("tasksync: VTODO changed while deleting; retrying next pass",
				"task_id", mapping.OPCTaskID, "uid", mapping.CalDAVUID)
			continue
		case err != nil:
			s.log.Error("tasksync: delete VTODO", "task_id", mapping.OPCTaskID, "uid", mapping.CalDAVUID, "error", err)
			return fmt.Errorf("tasksync: delete VTODO for OPC task %q: %w", mapping.OPCTaskID, err)
		default:
			result.DeletedRemote++
		}

		if err := s.saveDeletion(ctx, mapping); err != nil {
			return err
		}
		s.log.Info("tasksync: deleted VTODO for removed OPC task",
			"task_id", mapping.OPCTaskID, "uid", mapping.CalDAVUID)
	}
	return nil
}

func (s *Syncer) updateStatus(ctx context.Context, taskID, status, reason string) error {
	err := s.opc.UpdateTask(ctx, opc.TaskUpdate{ID: taskID, Status: &status, Reason: reason})
	if err != nil {
		s.log.Error("tasksync: update OPC task status", "task_id", taskID, "status", status, "error", err)
		return fmt.Errorf("tasksync: update OPC task %q to %s: %w", taskID, status, err)
	}
	return nil
}

func (s *Syncer) saveMapping(ctx context.Context, mapping state.TaskMap, action string) error {
	err := s.store.Tx(ctx, func(tx *state.Tx) error {
		if err := tx.UpsertTaskMap(ctx, mapping); err != nil {
			return err
		}
		if action == "" {
			return nil
		}
		return tx.LogAction(ctx, action, mapping.OPCTaskID, mapping.CalDAVUID)
	})
	if err != nil {
		s.log.Error("tasksync: save task mapping", "task_id", mapping.OPCTaskID, "error", err)
		return fmt.Errorf("tasksync: save mapping for OPC task %q: %w", mapping.OPCTaskID, err)
	}
	return nil
}

func (s *Syncer) saveDeletion(ctx context.Context, mapping state.TaskMap) error {
	err := s.store.Tx(ctx, func(tx *state.Tx) error {
		if err := tx.DeleteTaskMap(ctx, mapping.OPCTaskID); err != nil {
			return err
		}
		return tx.LogAction(ctx, "task.delete", mapping.OPCTaskID, mapping.CalDAVUID)
	})
	if err != nil {
		s.log.Error("tasksync: remove task mapping", "task_id", mapping.OPCTaskID, "error", err)
		return fmt.Errorf("tasksync: remove mapping for OPC task %q: %w", mapping.OPCTaskID, err)
	}
	return nil
}

func (s *Syncer) newMapping(task opc.Task, href, etag, status string) state.TaskMap {
	return state.TaskMap{
		OPCTaskID:     task.ID,
		CalDAVUID:     todoUID(task.ID),
		Href:          href,
		ETag:          etag,
		LastStatus:    status,
		OPCUpdateTime: formatUpdateTime(task.UpdateTime),
	}
}

func (s *Syncer) updatedMapping(mapping state.TaskMap, task opc.Task, etag, status string) state.TaskMap {
	href := mapping.Href
	if href == "" {
		href = s.hrefFor(mapping.CalDAVUID)
	}
	return state.TaskMap{
		OPCTaskID:     task.ID,
		CalDAVUID:     mapping.CalDAVUID,
		Href:          href,
		ETag:          etag,
		LastStatus:    status,
		OPCUpdateTime: formatUpdateTime(task.UpdateTime),
	}
}

// buildTodo converts an OPC task to a VTODO. status uses OPC's vocabulary
// ("needsAction" or "completed") and is translated to the iCalendar token.
// Only UID, Summary, Description, Due, Status, Completed, and LastModified are
// set; other VTODO properties are owned by the task list and are not
// preserved.
func (s *Syncer) buildTodo(task opc.Task, status string, completed *time.Time) caldav.Todo {
	due, allDay := dueFromOPC(task.DueTime, s.loc)
	return caldav.Todo{
		UID:          todoUID(task.ID),
		Summary:      task.Title,
		Description:  s.todoDescription(task),
		Due:          due,
		DueAllDay:    allDay,
		Completed:    completed,
		Status:       vtodoStatus(status),
		LastModified: s.now(),
	}
}

// vtodoStatus translates an OPC status to the iCalendar STATUS token.
func vtodoStatus(status string) string {
	if strings.EqualFold(strings.TrimSpace(status), "completed") {
		return "COMPLETED"
	}
	return "NEEDS-ACTION"
}

// completedTime prefers OPC's completion instant and otherwise keeps the one
// already on the VTODO, so a push from OPC does not erase it.
func (s *Syncer) completedTime(task opc.Task, remote *time.Time, completed bool) *time.Time {
	if !completed {
		return nil
	}
	if task.CompletedTime != 0 {
		t := time.UnixMilli(task.CompletedTime).UTC()
		return &t
	}
	return remote
}

func todoUID(taskID string) string {
	return uidPrefix + taskID + uidSuffix
}

func formatUpdateTime(millis int64) string {
	return strconv.FormatInt(millis, 10)
}

// isOpen treats anything other than OPC's completed status as open.
func isOpen(task opc.Task) bool {
	return !strings.EqualFold(strings.TrimSpace(task.Status), "completed")
}

// refreshNotebookNames fetches notebook names when a task links to a notebook
// that is not cached. A failure is logged and the reminder then omits the
// notebook name; it never fails the pass.
func (s *Syncer) refreshNotebookNames(ctx context.Context, tasks []opc.Task) {
	missing := false
	for _, task := range tasks {
		if _, ok := s.names[task.LinkFileID]; task.LinkFileID != "" && !ok {
			missing = true
			break
		}
	}
	if !missing {
		return
	}
	names, err := s.opc.NotebookNames(ctx)
	if err != nil {
		s.log.Warn("tasksync: could not list notebook names; reminders omit the notebook", "error", err)
		return
	}
	s.names = names
}

// todoDescription is the OPC detail followed by the notebook and page that
// created the task, when the task came from one. The notebook file ID is not
// shown, because it is opaque in Reminders; the notebook's name is used, and
// left out when it is unknown.
func (s *Syncer) todoDescription(task opc.Task) string {
	description := task.Detail
	if task.LinkFileID == "" {
		return description
	}
	line := fmt.Sprintf("From Supernote, page %d", task.LinkPage)
	if name := strings.TrimSuffix(s.names[task.LinkFileID], ".note"); name != "" {
		line = fmt.Sprintf("From Supernote: %s, page %d", name, task.LinkPage)
	}
	if description == "" {
		return line
	}
	return description + "\n" + line
}

// dueFromOPC converts epoch milliseconds to a due value. A time that is
// exactly midnight in loc becomes date-only, so Reminders shows it on the
// intended calendar day rather than at a time.
func dueFromOPC(millis int64, loc *time.Location) (*time.Time, bool) {
	if millis == 0 {
		return nil, false
	}
	due := time.UnixMilli(millis).In(loc)
	hour, minute, second := due.Clock()
	if hour == 0 && minute == 0 && second == 0 && due.Nanosecond() == 0 {
		return &due, true
	}
	return &due, false
}

// todoMatches reports whether a listed VTODO already has the fields OPC owns.
// It ignores properties the sync does not manage, such as DTSTAMP and
// SEQUENCE, and compares date-only due values by calendar date because
// iCalendar represents them in UTC while the OPC due time is in loc.
func todoMatches(existing, want caldav.Todo) bool {
	if existing.Summary != want.Summary || existing.Description != want.Description {
		return false
	}
	if normalizeTodoStatus(existing.Status) != normalizeTodoStatus(want.Status) {
		return false
	}
	return sameDue(existing.Due, existing.DueAllDay, want.Due, want.DueAllDay)
}

func normalizeTodoStatus(status string) string {
	status = strings.ToUpper(strings.TrimSpace(status))
	status = strings.ReplaceAll(status, "_", "-")
	switch status {
	case "", "NEEDSACTION", "NEEDS-ACTION":
		return "NEEDS-ACTION"
	}
	return status
}

func sameDue(a *time.Time, aAllDay bool, b *time.Time, bAllDay bool) bool {
	switch {
	case a == nil && b == nil:
		return true
	case a == nil || b == nil:
		return false
	case aAllDay != bAllDay:
		return false
	case aAllDay:
		ay, am, ad := a.Date()
		by, bm, bd := b.Date()
		return ay == by && am == bm && ad == bd
	default:
		return a.Truncate(time.Second).Equal(b.Truncate(time.Second))
	}
}

// hrefer is implemented by task lists that can report the object href Put
// writes for a UID. NewTaskList does; a test fake may do the same.
type hrefer interface {
	Href(uid string) string
}

func (s *Syncer) hrefFor(uid string) string {
	if h, ok := s.list.(hrefer); ok {
		return h.Href(uid)
	}
	return "/" + url.PathEscape(uid) + ".ics"
}

// caldavTaskList adapts a CalDAV client and VTODO collection to TaskList.
type caldavTaskList struct {
	client     *caldav.Client
	collection caldav.Collection
}

// NewTaskList returns the Fastmail VTODO collection as a TaskList.
func NewTaskList(c *caldav.Client, col caldav.Collection) TaskList {
	return &caldavTaskList{client: c, collection: col}
}

func (l *caldavTaskList) List(ctx context.Context) ([]caldav.Object, error) {
	return l.client.List(ctx, l.collection)
}

func (l *caldavTaskList) Put(ctx context.Context, uid, data, ifMatch string) (string, error) {
	return l.client.Put(ctx, l.collection, uid, data, ifMatch)
}

func (l *caldavTaskList) Delete(ctx context.Context, href, ifMatch string) error {
	return l.client.Delete(ctx, href, ifMatch)
}

// Href mirrors caldav.Client.Put's object URL for uid.
func (l *caldavTaskList) Href(uid string) string {
	return strings.TrimSuffix(l.collection.Href, "/") + "/" + url.PathEscape(uid) + ".ics"
}
