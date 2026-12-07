package tasksync

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/caldav"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

var errFakeFailure = errors.New("fake failure")

// fakeOPC is an in-memory OPC task store. Like the real server, UpdateTask
// advances UpdateTime so the next pass can notice the change it made.
type fakeOPC struct {
	mu         sync.Mutex
	tasks      map[string]opc.Task
	nextUpdate int64
	listCalls  int
	updates    int
	lastUpdate opc.TaskUpdate
	includeAll bool
	listErr    error
	updateErr  error
	names      map[string]string
	nameCalls  int
	nameErr    error
}

func newFakeOPC(tasks ...opc.Task) *fakeOPC {
	f := &fakeOPC{
		tasks:      make(map[string]opc.Task, len(tasks)),
		nextUpdate: 10000,
	}
	for _, task := range tasks {
		if task.Status == "" {
			task.Status = "needsAction"
		}
		if task.UpdateTime == 0 {
			task.UpdateTime = 1000
		}
		f.tasks[task.ID] = task
	}
	return f
}

func (f *fakeOPC) ListTasks(_ context.Context, includeCompleted bool) ([]opc.Task, []opc.TaskGroup, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.listCalls++
	f.includeAll = includeCompleted
	if f.listErr != nil {
		return nil, nil, f.listErr
	}
	ids := make([]string, 0, len(f.tasks))
	for id := range f.tasks {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	tasks := make([]opc.Task, 0, len(ids))
	for _, id := range ids {
		task := f.tasks[id]
		if includeCompleted || !strings.EqualFold(task.Status, "completed") {
			tasks = append(tasks, task)
		}
	}
	return tasks, nil, nil
}

func (f *fakeOPC) UpdateTask(_ context.Context, u opc.TaskUpdate) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.updates++
	f.lastUpdate = u
	if f.updateErr != nil {
		return f.updateErr
	}
	task, ok := f.tasks[u.ID]
	if !ok {
		return fmt.Errorf("fake OPC: task %q not found", u.ID)
	}
	if u.Title != nil {
		task.Title = *u.Title
	}
	if u.Detail != nil {
		task.Detail = *u.Detail
	}
	if u.Status != nil {
		task.Status = *u.Status
		if strings.EqualFold(*u.Status, "completed") {
			task.CompletedTime = 1_700_000_000_000
		}
	}
	if u.DueTime != nil {
		task.DueTime = *u.DueTime
	}
	task.UpdateTime = f.nextUpdate
	f.nextUpdate++
	f.tasks[u.ID] = task
	return nil
}

func (f *fakeOPC) task(id string) opc.Task {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.tasks[id]
}

func (f *fakeOPC) has(id string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, ok := f.tasks[id]
	return ok
}

func (f *fakeOPC) mutate(id string, fn func(*opc.Task)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	task := f.tasks[id]
	fn(&task)
	task.UpdateTime = f.nextUpdate
	f.nextUpdate++
	f.tasks[id] = task
}

func (f *fakeOPC) remove(id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.tasks, id)
}

func (f *fakeOPC) setListErr(err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.listErr = err
}

func (f *fakeOPC) calls() (lists, updates int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.listCalls, f.updates
}

// fakeList is an in-memory VTODO collection. A successful Put always bumps the
// ETag, as Fastmail does.
type fakeList struct {
	mu            sync.Mutex
	objects       map[string]caldav.Object
	nextETag      int
	listCalls     int
	putCalls      int
	deleteCalls   int
	putUIDs       []string
	putIfMatches  []string
	deleteMatches []string
	listErr       error
	nextPutErr    error
	nextDeleteErr error
	hrefBase      string
}

func newFakeList() *fakeList {
	return &fakeList{
		objects:  make(map[string]caldav.Object),
		hrefBase: "/tasks",
	}
}

func (l *fakeList) Href(uid string) string {
	return l.hrefBase + "/" + url.PathEscape(uid) + ".ics"
}

func (l *fakeList) List(context.Context) ([]caldav.Object, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.listCalls++
	if l.listErr != nil {
		return nil, l.listErr
	}
	uids := make([]string, 0, len(l.objects))
	for uid := range l.objects {
		uids = append(uids, uid)
	}
	sort.Strings(uids)
	objects := make([]caldav.Object, 0, len(uids))
	for _, uid := range uids {
		objects = append(objects, l.objects[uid])
	}
	return objects, nil
}

func (l *fakeList) Put(_ context.Context, uid, data, ifMatch string) (string, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.putCalls++
	l.putUIDs = append(l.putUIDs, uid)
	l.putIfMatches = append(l.putIfMatches, ifMatch)
	if l.nextPutErr != nil {
		err := l.nextPutErr
		l.nextPutErr = nil
		return "", err
	}

	existing, exists := l.objects[uid]
	switch {
	case ifMatch == "" && exists:
		return "", caldav.ErrPreconditionFailed
	case ifMatch != "" && !exists:
		return "", caldav.ErrNotFound
	case ifMatch != "" && existing.ETag != ifMatch:
		return "", caldav.ErrPreconditionFailed
	}

	l.nextETag++
	etag := fmt.Sprintf(`"etag-%d"`, l.nextETag)
	l.objects[uid] = caldav.Object{Href: l.Href(uid), ETag: etag, Data: data}
	return etag, nil
}

func (l *fakeList) Delete(_ context.Context, href, ifMatch string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.deleteCalls++
	l.deleteMatches = append(l.deleteMatches, ifMatch)
	if l.nextDeleteErr != nil {
		err := l.nextDeleteErr
		l.nextDeleteErr = nil
		return err
	}
	for uid, object := range l.objects {
		if object.Href != href {
			continue
		}
		if ifMatch != "" && object.ETag != ifMatch {
			return caldav.ErrPreconditionFailed
		}
		delete(l.objects, uid)
		return nil
	}
	return caldav.ErrNotFound
}

func (l *fakeList) seed(uid string, todo caldav.Todo) string {
	l.mu.Lock()
	defer l.mu.Unlock()
	todo.UID = uid
	l.nextETag++
	etag := fmt.Sprintf(`"etag-%d"`, l.nextETag)
	l.objects[uid] = caldav.Object{Href: l.Href(uid), ETag: etag, Data: caldav.BuildTodo(todo)}
	return etag
}

func (l *fakeList) setStatus(uid, status string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.rewrite(uid, func(todo *caldav.Todo) {
		todo.Status = status
		if status == "COMPLETED" {
			completed := time.Date(2026, 10, 5, 8, 0, 0, 0, time.UTC)
			todo.Completed = &completed
		} else {
			todo.Completed = nil
		}
	})
}

func (l *fakeList) setSummary(uid, summary string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.rewrite(uid, func(todo *caldav.Todo) {
		todo.Summary = summary
	})
}

func (l *fakeList) rewrite(uid string, fn func(*caldav.Todo)) {
	object, ok := l.objects[uid]
	if !ok {
		panic("fake list: no object for " + uid)
	}
	todo, err := caldav.ParseTodo(object.Data)
	if err != nil {
		panic(err)
	}
	fn(&todo)
	l.nextETag++
	object.ETag = fmt.Sprintf(`"etag-%d"`, l.nextETag)
	object.Data = caldav.BuildTodo(todo)
	l.objects[uid] = object
}

func (l *fakeList) object(uid string) (caldav.Object, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	object, ok := l.objects[uid]
	return object, ok
}

func (l *fakeList) has(uid string) bool {
	_, ok := l.object(uid)
	return ok
}

func (l *fakeList) todo(uid string) caldav.Todo {
	l.mu.Lock()
	defer l.mu.Unlock()
	object, ok := l.objects[uid]
	if !ok {
		panic("fake list: no object for " + uid)
	}
	todo, err := caldav.ParseTodo(object.Data)
	if err != nil {
		panic(err)
	}
	return todo
}

func (l *fakeList) count() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.objects)
}

func (l *fakeList) failNextPut(err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.nextPutErr = err
}

func (l *fakeList) setListErr(err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.listErr = err
}

func (l *fakeList) calls() (lists, puts, deletes int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.listCalls, l.putCalls, l.deleteCalls
}

func openStore(t *testing.T) *state.Store {
	t.Helper()
	store, err := state.Open(t.TempDir())
	if err != nil {
		t.Fatalf("state.Open: %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Errorf("close store: %v", err)
		}
	})
	return store
}

func sydney(t *testing.T) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation("Australia/Sydney")
	if err != nil {
		t.Fatalf("load Australia/Sydney: %v", err)
	}
	return loc
}

func newTestSyncer(t *testing.T, opcSource OPC, list TaskList, store *state.Store) *Syncer {
	t.Helper()
	return newTestSyncerWithOptions(t, Options{
		OPC:   opcSource,
		List:  list,
		Store: store,
	})
}

func newTestSyncerWithOptions(t *testing.T, opts Options) *Syncer {
	t.Helper()
	if opts.Loc == nil {
		opts.Loc = sydney(t)
	}
	if opts.Now == nil {
		opts.Now = func() time.Time {
			return time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
		}
	}
	if opts.Logger == nil {
		opts.Logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	return New(opts)
}

func mustMapping(t *testing.T, store *state.Store, taskID string) state.TaskMap {
	t.Helper()
	mapping, err := store.TaskMapByOPC(context.Background(), taskID)
	if err != nil {
		t.Fatalf("TaskMapByOPC(%q): %v", taskID, err)
	}
	return mapping
}

func mappingCount(t *testing.T, store *state.Store) int {
	t.Helper()
	mappings, err := store.ListTaskMaps(context.Background())
	if err != nil {
		t.Fatalf("ListTaskMaps: %v", err)
	}
	return len(mappings)
}

func actionCount(t *testing.T, store *state.Store) int {
	t.Helper()
	actions, err := store.RecentActions(context.Background(), 100)
	if err != nil {
		t.Fatalf("RecentActions: %v", err)
	}
	return len(actions)
}

func requireResult(t *testing.T, got, want Result) {
	t.Helper()
	if got != want {
		t.Fatalf("Run result = %+v, want %+v", got, want)
	}
}

func TestFirstPassCreatesOpenTasksOnly(t *testing.T) {
	loc := sydney(t)
	due := time.Date(2026, 10, 5, 9, 30, 0, 0, loc)
	source := newFakeOPC(
		opc.Task{
			ID: "t1", Title: "Buy milk", Detail: "2 litres", Status: "needsAction",
			DueTime: due.UnixMilli(), UpdateTime: 1000, LinkFileID: "nb-1", LinkPage: 3,
		},
		opc.Task{ID: "t2", Title: "Already done", Status: "completed", UpdateTime: 1000},
		opc.Task{ID: "t3", Title: "Linked only", Status: "needsAction", UpdateTime: 1000, LinkFileID: "nb-2", LinkPage: 7},
	)
	source.names = map[string]string{"nb-1": "DAILY.note"}
	list := newFakeList()
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	result, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	requireResult(t, result, Result{CreatedRemote: 2, Skipped: 1})

	lists, _ := source.calls()
	if lists != 1 || !source.includeAll {
		t.Fatalf("ListTasks calls = %d, includeCompleted = %v; want 1, true", lists, source.includeAll)
	}

	todo := list.todo(todoUID("t1"))
	if todo.UID != todoUID("t1") || todo.Summary != "Buy milk" {
		t.Fatalf("t1 VTODO = %+v, want UID %q and summary \"Buy milk\"", todo, todoUID("t1"))
	}
	if todo.Description != "2 litres\nFrom Supernote: DAILY, page 3" {
		t.Errorf("t1 description = %q, want detail plus link line", todo.Description)
	}
	if todo.Status != "NEEDS-ACTION" {
		t.Errorf("t1 status = %q, want NEEDS-ACTION", todo.Status)
	}
	if todo.Due == nil || todo.DueAllDay || !todo.Due.Equal(due.UTC()) {
		t.Errorf("t1 due = %v (all day %v), want timed %v", todo.Due, todo.DueAllDay, due.UTC())
	}

	linked := list.todo(todoUID("t3"))
	if linked.Description != "From Supernote, page 7" {
		t.Errorf("t3 description = %q, want just the link line", linked.Description)
	}
	if linked.Due != nil {
		t.Errorf("t3 due = %v, want none", linked.Due)
	}

	if _, ok := list.object(todoUID("t2")); ok {
		t.Error("completed OPC task without a mapping was created remotely")
	}
	if mappingCount(t, store) != 2 {
		t.Fatalf("mapping count = %d, want 2", mappingCount(t, store))
	}

	mapping := mustMapping(t, store, "t1")
	object, _ := list.object(todoUID("t1"))
	wantMapping := state.TaskMap{
		OPCTaskID:     "t1",
		CalDAVUID:     todoUID("t1"),
		Href:          list.Href(todoUID("t1")),
		ETag:          object.ETag,
		LastStatus:    "needsAction",
		OPCUpdateTime: "1000",
	}
	if mapping.OPCTaskID != wantMapping.OPCTaskID ||
		mapping.CalDAVUID != wantMapping.CalDAVUID ||
		mapping.Href != wantMapping.Href ||
		mapping.ETag != wantMapping.ETag ||
		mapping.LastStatus != wantMapping.LastStatus ||
		mapping.OPCUpdateTime != wantMapping.OPCUpdateTime {
		t.Errorf("t1 mapping = %+v, want %+v", mapping, wantMapping)
	}
	if actionCount(t, store) != 2 {
		t.Errorf("action count = %d, want 2 creates", actionCount(t, store))
	}

	_, puts, deletes := list.calls()
	_, updates := source.calls()
	second, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("second Run: %v", err)
	}
	requireResult(t, second, Result{Skipped: 1})
	_, putsAfter, deletesAfter := list.calls()
	_, updatesAfter := source.calls()
	if putsAfter != puts || deletesAfter != deletes || updatesAfter != updates {
		t.Fatalf("quiet second pass wrote: puts %d->%d, deletes %d->%d, OPC updates %d->%d",
			puts, putsAfter, deletes, deletesAfter, updates, updatesAfter)
	}
}

func TestOPCChangeUpdatesVTODOWithStoredETag(t *testing.T) {
	loc := sydney(t)
	source := newFakeOPC(opc.Task{
		ID: "t1", Title: "Buy milk", Detail: "2 litres", Status: "needsAction",
		DueTime: time.Date(2026, 10, 5, 9, 30, 0, 0, loc).UnixMilli(), UpdateTime: 1000,
	})
	list := newFakeList()
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("first Run: %v", err)
	}
	oldMapping := mustMapping(t, store, "t1")
	uid := oldMapping.CalDAVUID

	newDue := time.Date(2026, 10, 6, 18, 15, 0, 0, loc)
	source.mutate("t1", func(task *opc.Task) {
		task.Title = "Buy oat milk"
		task.DueTime = newDue.UnixMilli()
	})

	result, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("second Run: %v", err)
	}
	requireResult(t, result, Result{UpdatedRemote: 1})

	if len(list.putIfMatches) != 2 {
		t.Fatalf("Put calls = %d, want 2", len(list.putIfMatches))
	}
	if list.putIfMatches[1] != oldMapping.ETag {
		t.Errorf("update If-Match = %q, want stored ETag %q", list.putIfMatches[1], oldMapping.ETag)
	}
	todo := list.todo(uid)
	if todo.Summary != "Buy oat milk" {
		t.Errorf("VTODO summary = %q, want \"Buy oat milk\"", todo.Summary)
	}
	if todo.Due == nil || todo.DueAllDay || !todo.Due.Equal(newDue.UTC()) {
		t.Errorf("VTODO due = %v (all day %v), want %v", todo.Due, todo.DueAllDay, newDue.UTC())
	}

	mapping := mustMapping(t, store, "t1")
	object, _ := list.object(uid)
	if mapping.ETag != object.ETag || mapping.ETag == oldMapping.ETag {
		t.Errorf("mapping ETag = %q, want new VTODO ETag %q", mapping.ETag, object.ETag)
	}
	if want := strconv.FormatInt(source.task("t1").UpdateTime, 10); mapping.OPCUpdateTime != want {
		t.Errorf("mapping OPCUpdateTime = %q, want %q", mapping.OPCUpdateTime, want)
	}

	_, puts, _ := list.calls()
	_, updates := source.calls()
	third, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("third Run: %v", err)
	}
	requireResult(t, third, Result{})
	_, putsAfter, _ := list.calls()
	_, updatesAfter := source.calls()
	if putsAfter != puts || updatesAfter != updates {
		t.Fatalf("quiet third pass wrote: puts %d->%d, OPC updates %d->%d", puts, putsAfter, updates, updatesAfter)
	}
}

func TestRemoteCompletionCompletesOPC(t *testing.T) {
	source := newFakeOPC(opc.Task{ID: "t1", Title: "Buy milk", Status: "needsAction", UpdateTime: 1000})
	list := newFakeList()
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("first Run: %v", err)
	}
	uid := mustMapping(t, store, "t1").CalDAVUID
	list.setStatus(uid, "COMPLETED")

	result, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("second Run: %v", err)
	}
	requireResult(t, result, Result{CompletedLocal: 1})

	_, updates := source.calls()
	if updates != 1 {
		t.Fatalf("OPC UpdateTask calls = %d, want 1", updates)
	}
	update := source.lastUpdate
	if update.ID != "t1" || update.Reason != "completed in Reminders" {
		t.Errorf("UpdateTask = %+v, want t1 completed in Reminders", update)
	}
	if update.Status == nil || *update.Status != "completed" {
		t.Errorf("UpdateTask status = %v, want completed", update.Status)
	}
	if got := source.task("t1").Status; got != "completed" {
		t.Errorf("OPC task status = %q, want completed", got)
	}

	mapping := mustMapping(t, store, "t1")
	object, _ := list.object(uid)
	if mapping.LastStatus != "completed" {
		t.Errorf("mapping LastStatus = %q, want completed", mapping.LastStatus)
	}
	if mapping.ETag != object.ETag {
		t.Errorf("mapping ETag = %q, want %q", mapping.ETag, object.ETag)
	}
	if got := list.todo(uid).Status; got != "COMPLETED" {
		t.Errorf("VTODO status = %q, want COMPLETED", got)
	}

	_, puts, _ := list.calls()
	_, updates = source.calls()
	third, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("third Run: %v", err)
	}
	requireResult(t, third, Result{})
	_, putsAfter, _ := list.calls()
	_, updatesAfter := source.calls()
	if putsAfter != puts || updatesAfter != updates {
		t.Fatalf("quiet third pass wrote: puts %d->%d, OPC updates %d->%d", puts, putsAfter, updates, updatesAfter)
	}
}

func TestRemoteReopenReopensUnchangedOPC(t *testing.T) {
	source := newFakeOPC(opc.Task{ID: "t1", Title: "Buy milk", Status: "needsAction", UpdateTime: 1000})
	list := newFakeList()
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("first Run: %v", err)
	}
	uid := mustMapping(t, store, "t1").CalDAVUID

	// Complete the task on the tablet; the next pass pushes that to the VTODO.
	source.mutate("t1", func(task *opc.Task) {
		task.Status = "completed"
		task.CompletedTime = 1_700_000_000_000
	})
	if result, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("second Run: %v", err)
	} else {
		requireResult(t, result, Result{UpdatedRemote: 1})
	}
	if got := list.todo(uid).Status; got != "COMPLETED" {
		t.Fatalf("VTODO status = %q, want COMPLETED", got)
	}
	mapping := mustMapping(t, store, "t1")
	if mapping.LastStatus != "completed" {
		t.Fatalf("mapping LastStatus = %q, want completed", mapping.LastStatus)
	}

	list.setStatus(uid, "NEEDS-ACTION")
	result, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("third Run: %v", err)
	}
	requireResult(t, result, Result{ReopenedLocal: 1})

	_, updates := source.calls()
	if updates != 1 {
		t.Fatalf("OPC UpdateTask calls = %d, want 1", updates)
	}
	update := source.lastUpdate
	if update.Reason != "reopened in Reminders" {
		t.Errorf("reopen reason = %q, want \"reopened in Reminders\"", update.Reason)
	}
	if update.Status == nil || *update.Status != "needsAction" {
		t.Errorf("reopen status = %v, want needsAction", update.Status)
	}
	if got := source.task("t1").Status; got != "needsAction" {
		t.Errorf("OPC task status = %q, want needsAction", got)
	}
	if got := mustMapping(t, store, "t1").LastStatus; got != "needsAction" {
		t.Errorf("mapping LastStatus = %q, want needsAction", got)
	}

	_, puts, _ := list.calls()
	_, updates = source.calls()
	fourth, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("fourth Run: %v", err)
	}
	requireResult(t, fourth, Result{})
	_, putsAfter, _ := list.calls()
	_, updatesAfter := source.calls()
	if putsAfter != puts || updatesAfter != updates {
		t.Fatalf("quiet fourth pass wrote: puts %d->%d, OPC updates %d->%d", puts, putsAfter, updates, updatesAfter)
	}
}

func TestRemoteReopenNotAppliedWhenOPCChangedToo(t *testing.T) {
	source := newFakeOPC(opc.Task{ID: "t1", Title: "Buy milk", Status: "needsAction", UpdateTime: 1000})
	list := newFakeList()
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("first Run: %v", err)
	}
	uid := mustMapping(t, store, "t1").CalDAVUID

	source.mutate("t1", func(task *opc.Task) {
		task.Status = "completed"
		task.CompletedTime = 1_700_000_000_000
	})
	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("second Run: %v", err)
	}

	// Both sides change: OPC edits the title (and stays completed) while
	// Reminders reopens the VTODO. Completion wins, so OPC stays completed.
	source.mutate("t1", func(task *opc.Task) {
		task.Title = "Buy oat milk"
	})
	list.setStatus(uid, "NEEDS-ACTION")

	result, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("third Run: %v", err)
	}
	requireResult(t, result, Result{UpdatedRemote: 1})
	if _, updates := source.calls(); updates != 0 {
		t.Errorf("OPC UpdateTask calls = %d, want no reopen (0)", updates)
	}
	if got := source.task("t1").Status; got != "completed" {
		t.Errorf("OPC task status = %q, want completed", got)
	}
	todo := list.todo(uid)
	if todo.Status != "COMPLETED" || todo.Summary != "Buy oat milk" {
		t.Errorf("VTODO = status %q summary %q, want COMPLETED with OPC title", todo.Status, todo.Summary)
	}
}

func TestBothChangedRemoteCompletionWins(t *testing.T) {
	source := newFakeOPC(opc.Task{ID: "t1", Title: "Buy milk", Status: "needsAction", UpdateTime: 1000})
	list := newFakeList()
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("first Run: %v", err)
	}
	uid := mustMapping(t, store, "t1").CalDAVUID

	source.mutate("t1", func(task *opc.Task) {
		task.Title = "Buy oat milk"
	})
	list.setStatus(uid, "COMPLETED")
	remoteObject, _ := list.object(uid)

	result, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("second Run: %v", err)
	}
	requireResult(t, result, Result{UpdatedRemote: 1, CompletedLocal: 1})

	_, updates := source.calls()
	if updates != 1 {
		t.Fatalf("OPC UpdateTask calls = %d, want 1", updates)
	}
	if got := source.task("t1").Status; got != "completed" {
		t.Errorf("OPC task status = %q, want completed", got)
	}
	if got := list.putIfMatches[len(list.putIfMatches)-1]; got != remoteObject.ETag {
		t.Errorf("both-changed If-Match = %q, want current remote ETag %q", got, remoteObject.ETag)
	}
	todo := list.todo(uid)
	if todo.Status != "COMPLETED" {
		t.Errorf("VTODO status = %q, want COMPLETED", todo.Status)
	}
	if todo.Summary != "Buy oat milk" {
		t.Errorf("VTODO summary = %q, want OPC title", todo.Summary)
	}
	mapping := mustMapping(t, store, "t1")
	if mapping.LastStatus != "completed" {
		t.Errorf("mapping LastStatus = %q, want completed", mapping.LastStatus)
	}
}

func TestStaleETagConflictSkipsAndRetries(t *testing.T) {
	source := newFakeOPC(opc.Task{ID: "t1", Title: "Buy milk", Status: "needsAction", UpdateTime: 1000})
	list := newFakeList()
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("first Run: %v", err)
	}
	uid := mustMapping(t, store, "t1").CalDAVUID
	before := mustMapping(t, store, "t1")

	source.mutate("t1", func(task *opc.Task) {
		task.Title = "Buy oat milk"
	})
	list.setSummary(uid, "edited in Reminders")
	list.failNextPut(caldav.ErrPreconditionFailed)

	result, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("conflicting Run returned error: %v", err)
	}
	requireResult(t, result, Result{})
	after := mustMapping(t, store, "t1")
	if after.OPCTaskID != before.OPCTaskID || after.CalDAVUID != before.CalDAVUID ||
		after.Href != before.Href || after.ETag != before.ETag ||
		after.LastStatus != before.LastStatus || after.OPCUpdateTime != before.OPCUpdateTime ||
		!after.SyncedAt.Equal(before.SyncedAt) {
		t.Fatalf("conflict changed the mapping:\n before %+v\n after  %+v", before, after)
	}
	if got := list.todo(uid).Summary; got != "edited in Reminders" {
		t.Errorf("conflict overwrote the VTODO: summary = %q", got)
	}

	result, err = syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("retry Run: %v", err)
	}
	requireResult(t, result, Result{UpdatedRemote: 1})
	if got := list.todo(uid).Summary; got != "Buy oat milk" {
		t.Errorf("retry VTODO summary = %q, want OPC title", got)
	}
	mapping := mustMapping(t, store, "t1")
	object, _ := list.object(uid)
	if mapping.ETag != object.ETag {
		t.Errorf("retry mapping ETag = %q, want %q", mapping.ETag, object.ETag)
	}
}

func TestAdoptsExistingVTODOOnCreateConflict(t *testing.T) {
	source := newFakeOPC(opc.Task{ID: "t1", Title: "OPC title", Status: "needsAction", UpdateTime: 1000})
	list := newFakeList()
	uid := todoUID("t1")
	etag := list.seed(uid, caldav.Todo{
		Summary: "Created elsewhere",
		Status:  "NEEDS-ACTION",
	})
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	result, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	requireResult(t, result, Result{})

	if len(list.putUIDs) != 1 || list.putUIDs[0] != uid {
		t.Fatalf("Put UIDs = %v, want one create-only attempt for %q", list.putUIDs, uid)
	}
	if list.putIfMatches[0] != "" {
		t.Errorf("create attempt If-Match = %q, want empty (create-only)", list.putIfMatches[0])
	}
	if got := list.todo(uid).Summary; got != "Created elsewhere" {
		t.Errorf("adoption overwrote VTODO summary: %q", got)
	}
	mapping := mustMapping(t, store, "t1")
	if mapping.ETag != etag {
		t.Errorf("adopted ETag = %q, want existing %q", mapping.ETag, etag)
	}
	if mapping.Href != list.Href(uid) {
		t.Errorf("adopted Href = %q, want %q", mapping.Href, list.Href(uid))
	}
	if mapping.OPCUpdateTime != "1000" || mapping.LastStatus != "needsAction" {
		t.Errorf("adopted mapping = %+v, want OPC state", mapping)
	}

	_, puts, _ := list.calls()
	second, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("second Run: %v", err)
	}
	requireResult(t, second, Result{})
	_, putsAfter, _ := list.calls()
	if putsAfter != puts {
		t.Errorf("quiet pass wrote %d new PUTs", putsAfter-puts)
	}
}

func TestDeletedOPCRemovesVTODOAndMapping(t *testing.T) {
	source := newFakeOPC(
		opc.Task{ID: "t1", Title: "One", Status: "needsAction", UpdateTime: 1000},
		opc.Task{ID: "t2", Title: "Two", Status: "needsAction", UpdateTime: 1000},
	)
	list := newFakeList()
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("first Run: %v", err)
	}
	mapping := mustMapping(t, store, "t1")
	source.remove("t1")

	result, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("second Run: %v", err)
	}
	requireResult(t, result, Result{DeletedRemote: 1})

	if list.has(mapping.CalDAVUID) {
		t.Error("VTODO for deleted OPC task still exists")
	}
	if _, err := store.TaskMapByOPC(context.Background(), "t1"); !errors.Is(err, state.ErrNotFound) {
		t.Errorf("mapping for deleted OPC task: %v, want state.ErrNotFound", err)
	}
	if mappingCount(t, store) != 1 {
		t.Errorf("mapping count = %d, want 1", mappingCount(t, store))
	}
	if !list.has(todoUID("t2")) {
		t.Error("VTODO for remaining OPC task was deleted")
	}
	if got := list.deleteMatches[0]; got != mapping.ETag {
		t.Errorf("delete If-Match = %q, want %q", got, mapping.ETag)
	}

	_, _, deletes := list.calls()
	third, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("third Run: %v", err)
	}
	requireResult(t, third, Result{})
	_, _, deletesAfter := list.calls()
	if deletesAfter != deletes {
		t.Errorf("quiet pass made %d extra delete calls", deletesAfter-deletes)
	}
}

func TestDeletionCapSkipsOnlyDeletionsAndStillSyncs(t *testing.T) {
	var tasks []opc.Task
	var deleted []string
	for i := 1; i <= MaxDeletions+1; i++ {
		id := fmt.Sprintf("deleted-%d", i)
		deleted = append(deleted, id)
		tasks = append(tasks, opc.Task{
			ID:         id,
			Title:      fmt.Sprintf("Task %d", i),
			Status:     "needsAction",
			UpdateTime: 1000,
		})
	}
	tasks = append(tasks,
		opc.Task{ID: "keep-complete", Title: "Complete me", Status: "needsAction", UpdateTime: 1000},
		opc.Task{ID: "keep-retitle", Title: "Old title", Status: "needsAction", UpdateTime: 1000},
	)
	source := newFakeOPC(tasks...)
	list := newFakeList()
	store := openStore(t)
	var logs strings.Builder
	syncer := newTestSyncerWithOptions(t, Options{
		OPC:    source,
		List:   list,
		Store:  store,
		Logger: slog.New(slog.NewTextHandler(&logs, nil)),
	})

	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("first Run: %v", err)
	}
	before := make(map[string]state.TaskMap, len(deleted))
	for _, id := range deleted {
		before[id] = mustMapping(t, store, id)
	}
	putsBefore := len(list.putUIDs)
	deletesBefore := list.deleteCalls

	for _, id := range deleted {
		source.remove(id)
	}
	source.mutate("keep-retitle", func(task *opc.Task) {
		task.Title = "New title"
	})
	list.setStatus(todoUID("keep-complete"), "COMPLETED")
	source.mutate("new-task", func(task *opc.Task) {
		task.ID = "new-task"
		task.Title = "New task"
		task.Status = "needsAction"
	})

	result, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("second Run: %v", err)
	}
	requireResult(t, result, Result{
		CreatedRemote:    1,
		UpdatedRemote:    1,
		CompletedLocal:   1,
		SkippedDeletions: len(deleted),
	})

	if list.deleteCalls != deletesBefore {
		t.Errorf("delete calls = %d after skipped pass, want %d", list.deleteCalls, deletesBefore)
	}
	if got := list.todo(todoUID("keep-retitle")).Summary; got != "New title" {
		t.Errorf("retitled VTODO summary = %q, want OPC title", got)
	}
	if got := source.task("keep-complete").Status; got != "completed" {
		t.Errorf("remote completion did not complete OPC task: status = %q", got)
	}
	if !list.has(todoUID("new-task")) {
		t.Error("new OPC task was not created as a VTODO")
	}

	for _, id := range deleted {
		if !list.has(todoUID(id)) {
			t.Errorf("VTODO for missing OPC task %q was deleted despite the cap", id)
		}
		after := mustMapping(t, store, id)
		if after.ETag != before[id].ETag || after.LastStatus != before[id].LastStatus ||
			after.OPCUpdateTime != before[id].OPCUpdateTime || after.Href != before[id].Href {
			t.Errorf("mapping for missing OPC task %q changed: before %+v after %+v", id, before[id], after)
		}
		uid := todoUID(id)
		for _, putUID := range list.putUIDs[putsBefore:] {
			if putUID == uid {
				t.Errorf("missing mapped task %q was recreated or rewritten", id)
			}
		}
	}

	logged := logs.String()
	if !strings.Contains(logged, "level=ERROR") ||
		!strings.Contains(logged, "deletions="+strconv.Itoa(len(deleted))) ||
		!strings.Contains(logged, "limit="+strconv.Itoa(MaxDeletions)) {
		t.Errorf("log does not report the skipped deletions and limit:\n%s", logged)
	}
}

func TestDeletionsAtLimitStillRun(t *testing.T) {
	var tasks []opc.Task
	for i := 1; i <= MaxDeletions; i++ {
		tasks = append(tasks, opc.Task{
			ID:         fmt.Sprintf("t%d", i),
			Title:      fmt.Sprintf("Task %d", i),
			Status:     "needsAction",
			UpdateTime: 1000,
		})
	}
	source := newFakeOPC(tasks...)
	list := newFakeList()
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("first Run: %v", err)
	}
	for _, task := range tasks {
		source.remove(task.ID)
	}

	result, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("second Run: %v", err)
	}
	requireResult(t, result, Result{DeletedRemote: MaxDeletions})
	if list.count() != 0 {
		t.Errorf("VTODO count = %d, want 0", list.count())
	}
	if mappingCount(t, store) != 0 {
		t.Errorf("mapping count = %d, want 0", mappingCount(t, store))
	}
}

func TestPendingDeletionsIsReadOnlyAndOrdered(t *testing.T) {
	source := newFakeOPC(
		opc.Task{ID: "t1", Title: "One", Status: "needsAction", UpdateTime: 1000},
		opc.Task{ID: "t2", Title: "Two", Status: "needsAction", UpdateTime: 1000},
		opc.Task{ID: "t3", Title: "Three", Status: "needsAction", UpdateTime: 1000},
		opc.Task{ID: "t4", Title: "Four", Status: "needsAction", UpdateTime: 1000},
	)
	list := newFakeList()
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("first Run: %v", err)
	}
	source.remove("t3")
	source.remove("t1")
	listCalls, _, deletesBefore := list.calls()
	before := mustMapping(t, store, "t1")

	pending, err := syncer.PendingDeletions(context.Background())
	if err != nil {
		t.Fatalf("PendingDeletions: %v", err)
	}
	if len(pending) != 2 || pending[0].OPCTaskID != "t1" || pending[1].OPCTaskID != "t3" {
		t.Fatalf("PendingDeletions = %+v, want t1 then t3", pending)
	}
	if listCallsAfter, _, _ := list.calls(); listCallsAfter != listCalls {
		t.Errorf("PendingDeletions listed VTODOs %d times, want none", listCallsAfter-listCalls)
	}
	if _, _, deletesAfter := list.calls(); deletesAfter != deletesBefore {
		t.Errorf("PendingDeletions made %d delete calls", deletesAfter-deletesBefore)
	}
	if !list.has(todoUID("t1")) || !list.has(todoUID("t3")) {
		t.Error("PendingDeletions deleted a VTODO")
	}
	if after := mustMapping(t, store, "t1"); after.ETag != before.ETag || after.OPCUpdateTime != before.OPCUpdateTime {
		t.Errorf("PendingDeletions changed a mapping: before %+v after %+v", before, after)
	}
}

func TestRunWithDeletionLimitApprovesPendingBatch(t *testing.T) {
	var tasks []opc.Task
	var deleted []string
	for i := 1; i <= MaxDeletions+1; i++ {
		id := fmt.Sprintf("t%d", i)
		deleted = append(deleted, id)
		tasks = append(tasks, opc.Task{
			ID:         id,
			Title:      fmt.Sprintf("Task %d", i),
			Status:     "needsAction",
			UpdateTime: 1000,
		})
	}
	tasks = append(tasks, opc.Task{ID: "keep", Title: "Keep", Status: "needsAction", UpdateTime: 1000})
	source := newFakeOPC(tasks...)
	list := newFakeList()
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("first Run: %v", err)
	}
	for _, id := range deleted {
		source.remove(id)
	}

	result, err := syncer.RunWithDeletionLimit(context.Background(), len(deleted))
	if err != nil {
		t.Fatalf("RunWithDeletionLimit: %v", err)
	}
	requireResult(t, result, Result{DeletedRemote: len(deleted)})
	for _, id := range deleted {
		if list.has(todoUID(id)) {
			t.Errorf("VTODO for approved deletion %q still exists", id)
		}
		if _, err := store.TaskMapByOPC(context.Background(), id); !errors.Is(err, state.ErrNotFound) {
			t.Errorf("mapping for approved deletion %q: %v, want state.ErrNotFound", id, err)
		}
	}
	if !list.has(todoUID("keep")) {
		t.Error("unrelated VTODO was deleted")
	}
	pending, err := syncer.PendingDeletions(context.Background())
	if err != nil {
		t.Fatalf("PendingDeletions after approval: %v", err)
	}
	if len(pending) != 0 {
		t.Errorf("pending deletions after approval = %+v, want none", pending)
	}
}

func TestRunWithDeletionLimitRefusesUnapprovedBatch(t *testing.T) {
	var tasks []opc.Task
	var deleted []string
	for i := 1; i <= MaxDeletions+1; i++ {
		id := fmt.Sprintf("t%d", i)
		deleted = append(deleted, id)
		tasks = append(tasks, opc.Task{
			ID:         id,
			Title:      fmt.Sprintf("Task %d", i),
			Status:     "needsAction",
			UpdateTime: 1000,
		})
	}
	tasks = append(tasks,
		opc.Task{ID: "keep", Title: "Old title", Status: "needsAction", UpdateTime: 1000},
	)
	source := newFakeOPC(tasks...)
	list := newFakeList()
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("first Run: %v", err)
	}
	for _, id := range deleted {
		source.remove(id)
	}
	source.mutate("keep", func(task *opc.Task) {
		task.Title = "New title"
	})
	source.mutate("new-task", func(task *opc.Task) {
		task.ID = "new-task"
		task.Title = "New task"
		task.Status = "needsAction"
	})
	putsBefore := len(list.putUIDs)
	deletesBefore := list.deleteCalls
	mappingsBefore := mappingCount(t, store)

	result, err := syncer.RunWithDeletionLimit(context.Background(), MaxDeletions)
	if err == nil {
		t.Fatal("RunWithDeletionLimit succeeded with fewer approvals than pending deletions")
	}
	if !strings.Contains(err.Error(), "6 VTODOs are pending deletion") ||
		!strings.Contains(err.Error(), "only 5 were approved") {
		t.Errorf("error = %v, want pending and approved counts", err)
	}
	if result.SkippedDeletions != len(deleted) {
		t.Errorf("result.SkippedDeletions = %d, want %d", result.SkippedDeletions, len(deleted))
	}
	if len(list.putUIDs) != putsBefore {
		t.Errorf("refused pass made %d VTODO writes", len(list.putUIDs)-putsBefore)
	}
	if list.deleteCalls != deletesBefore {
		t.Errorf("refused pass made %d deletes", list.deleteCalls-deletesBefore)
	}
	if mappingCount(t, store) != mappingsBefore {
		t.Errorf("refused pass changed mapping count from %d to %d", mappingsBefore, mappingCount(t, store))
	}
	if got := list.todo(todoUID("keep")).Summary; got != "Old title" {
		t.Errorf("refused pass updated unrelated VTODO: summary = %q", got)
	}
	if list.has(todoUID("new-task")) {
		t.Error("refused pass created a VTODO")
	}

	result, err = syncer.RunWithDeletionLimit(context.Background(), len(deleted))
	if err != nil {
		t.Fatalf("approved RunWithDeletionLimit: %v", err)
	}
	requireResult(t, result, Result{DeletedRemote: len(deleted), UpdatedRemote: 1, CreatedRemote: 1})
	if got := list.todo(todoUID("keep")).Summary; got != "New title" {
		t.Errorf("approved pass did not update the VTODO title: %q", got)
	}
	if !list.has(todoUID("new-task")) {
		t.Error("approved pass did not create the new VTODO")
	}
}

func TestUnmappedVTODOsAreUntouched(t *testing.T) {
	list := newFakeList()
	list.seed("handmade@example.com", caldav.Todo{Summary: "Made by hand", Status: "NEEDS-ACTION"})
	list.seed(todoUID("ghost"), caldav.Todo{Summary: "Unknown task", Status: "COMPLETED"})
	source := newFakeOPC()
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	result, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	requireResult(t, result, Result{})
	_, _, deletes := list.calls()
	if deletes != 0 {
		t.Errorf("delete calls = %d, want 0", deletes)
	}
	if list.count() != 2 {
		t.Errorf("VTODO count = %d, want 2", list.count())
	}
	if mappingCount(t, store) != 0 {
		t.Errorf("mapping count = %d, want 0", mappingCount(t, store))
	}
	if got := list.todo("handmade@example.com").Summary; got != "Made by hand" {
		t.Errorf("hand-made VTODO summary = %q, want unchanged", got)
	}
}

func TestFetchFailureChangesNothing(t *testing.T) {
	t.Run("OPC list", func(t *testing.T) {
		source := newFakeOPC(opc.Task{ID: "t1", Title: "Buy milk", Status: "needsAction", UpdateTime: 1000})
		list := newFakeList()
		store := openStore(t)
		syncer := newTestSyncer(t, source, list, store)

		if _, err := syncer.Run(context.Background()); err != nil {
			t.Fatalf("first Run: %v", err)
		}
		before := mustMapping(t, store, "t1")
		_, puts, deletes := list.calls()
		_, updates := source.calls()

		source.setListErr(errFakeFailure)
		if _, err := syncer.Run(context.Background()); !errors.Is(err, errFakeFailure) {
			t.Fatalf("Run error = %v, want fake failure", err)
		}
		after := mustMapping(t, store, "t1")
		if after.ETag != before.ETag || after.OPCUpdateTime != before.OPCUpdateTime {
			t.Errorf("mapping changed on fetch failure: before %+v after %+v", before, after)
		}
		_, putsAfter, deletesAfter := list.calls()
		_, updatesAfter := source.calls()
		if putsAfter != puts || deletesAfter != deletes || updatesAfter != updates {
			t.Errorf("fetch failure wrote: puts %d->%d, deletes %d->%d, updates %d->%d",
				puts, putsAfter, deletes, deletesAfter, updates, updatesAfter)
		}
	})

	t.Run("VTODO list", func(t *testing.T) {
		source := newFakeOPC(opc.Task{ID: "t1", Title: "Buy milk", Status: "needsAction", UpdateTime: 1000})
		list := newFakeList()
		store := openStore(t)
		syncer := newTestSyncer(t, source, list, store)

		list.setListErr(errFakeFailure)
		if _, err := syncer.Run(context.Background()); !errors.Is(err, errFakeFailure) {
			t.Fatalf("Run error = %v, want fake failure", err)
		}
		_, puts, deletes := list.calls()
		_, updates := source.calls()
		if puts != 0 || deletes != 0 || updates != 0 {
			t.Errorf("fetch failure wrote: puts %d, deletes %d, OPC updates %d", puts, deletes, updates)
		}
		if mappingCount(t, store) != 0 {
			t.Errorf("mapping count = %d, want 0", mappingCount(t, store))
		}
	})
}

func TestDueMidnightInSydneyIsDateOnly(t *testing.T) {
	loc := sydney(t)
	midnight := time.Date(2026, 10, 4, 0, 0, 0, 0, loc)
	timed := time.Date(2026, 10, 5, 9, 30, 0, 0, loc)
	source := newFakeOPC(
		opc.Task{ID: "midnight", Title: "All day", Status: "needsAction", DueTime: midnight.UnixMilli(), UpdateTime: 1000},
		opc.Task{ID: "timed", Title: "At half nine", Status: "needsAction", DueTime: timed.UnixMilli(), UpdateTime: 1000},
	)
	list := newFakeList()
	store := openStore(t)
	syncer := newTestSyncer(t, source, list, store)

	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("Run: %v", err)
	}

	midnightObject, _ := list.object(todoUID("midnight"))
	if !strings.Contains(midnightObject.Data, "DUE;VALUE=DATE:20261004") {
		t.Errorf("midnight VTODO has no date-only due on 2026-10-04:\n%s", midnightObject.Data)
	}
	midnightTodo := list.todo(todoUID("midnight"))
	if !midnightTodo.DueAllDay || midnightTodo.Due == nil {
		t.Fatalf("midnight due all day = %v, due = %v; want date-only", midnightTodo.DueAllDay, midnightTodo.Due)
	}
	if year, month, day := midnightTodo.Due.Date(); year != 2026 || month != time.October || day != 4 {
		t.Errorf("midnight due date = %v, want 2026-10-04", midnightTodo.Due)
	}

	// Sydney moves to AEDT on 2026-10-04, so 09:30 the next day is
	// 22:30Z the day before.
	timedObject, _ := list.object(todoUID("timed"))
	if !strings.Contains(timedObject.Data, "DUE:20261004T223000Z") {
		t.Errorf("timed VTODO has no UTC due 20261004T223000Z:\n%s", timedObject.Data)
	}
	timedTodo := list.todo(todoUID("timed"))
	if timedTodo.DueAllDay || timedTodo.Due == nil {
		t.Fatalf("timed due all day = %v, due = %v; want timed", timedTodo.DueAllDay, timedTodo.Due)
	}
	wantTimed := time.Date(2026, 10, 4, 22, 30, 0, 0, time.UTC)
	if !timedTodo.Due.Equal(wantTimed) {
		t.Errorf("timed due = %v, want %v", timedTodo.Due, wantTimed)
	}
}

func (f *fakeOPC) NotebookNames(context.Context) (map[string]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.nameCalls++
	return f.names, f.nameErr
}

func TestReminderNamesTheNotebookAndFallsBackWithoutOne(t *testing.T) {
	source := newFakeOPC(
		opc.Task{ID: "t1", Title: "Known", UpdateTime: 1000, LinkFileID: "nb-1", LinkPage: 43},
		opc.Task{ID: "t2", Title: "Unknown notebook", UpdateTime: 1000, LinkFileID: "nb-gone", LinkPage: 2},
	)
	source.names = map[string]string{"nb-1": "DAILY.note"}
	list := newFakeList()
	syncer := newTestSyncer(t, source, list, openStore(t))

	if _, err := syncer.Run(context.Background()); err != nil {
		t.Fatalf("Run: %v", err)
	}
	if got := list.todo(todoUID("t1")).Description; got != "From Supernote: DAILY, page 43" {
		t.Errorf("known notebook description = %q", got)
	}
	if got := list.todo(todoUID("t2")).Description; got != "From Supernote, page 2" {
		t.Errorf("unknown notebook description = %q", got)
	}
}

func TestNotebookNamesAreFetchedOnlyForUnknownNotebooks(t *testing.T) {
	source := newFakeOPC(opc.Task{ID: "t1", Title: "Known", UpdateTime: 1000, LinkFileID: "nb-1", LinkPage: 1})
	source.names = map[string]string{"nb-1": "DAILY.note"}
	syncer := newTestSyncer(t, source, newFakeList(), openStore(t))

	for i := 0; i < 3; i++ {
		if _, err := syncer.Run(context.Background()); err != nil {
			t.Fatalf("Run %d: %v", i, err)
		}
	}
	if source.nameCalls != 1 {
		t.Errorf("NotebookNames calls over 3 passes = %d, want 1", source.nameCalls)
	}
}

func TestNotebookNameFailureDoesNotFailThePass(t *testing.T) {
	source := newFakeOPC(opc.Task{ID: "t1", Title: "Task", UpdateTime: 1000, LinkFileID: "nb-1", LinkPage: 5})
	source.nameErr = errFakeFailure
	list := newFakeList()
	syncer := newTestSyncer(t, source, list, openStore(t))

	result, err := syncer.Run(context.Background())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	requireResult(t, result, Result{CreatedRemote: 1})
	if got := list.todo(todoUID("t1")).Description; got != "From Supernote, page 5" {
		t.Errorf("description = %q, want the page line without a notebook", got)
	}
}
