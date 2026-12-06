package pipeline

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"path"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/caldav"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

type fakeOPC struct {
	mu sync.Mutex

	pages         []opc.Page
	transcriptErr error

	tasks     []opc.Task
	groups    []opc.TaskGroup
	nextTask  int
	created   []opc.NewTask
	updates   []opc.TaskUpdate
	listCalls int
	createErr error
	updateErr error
	listErr   error

	files     map[string]opc.Note
	nextFile  int
	findCalls int
	uploads   []fakeUpload
	appends   []fakeAppend
	uploadErr error
	appendErr error
	findErr   error
}

type fakeUpload struct {
	Dir      string
	FileName string
	Title    string
	Markdown string
	Reason   string
}

type fakeAppend struct {
	FileID   string
	Markdown string
	Reason   string
}

func newFakeOPC() *fakeOPC {
	return &fakeOPC{files: map[string]opc.Note{}}
}

func (f *fakeOPC) GetNotebookTranscript(ctx context.Context, fileID string) ([]opc.Page, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.transcriptErr != nil {
		return nil, f.transcriptErr
	}
	return append([]opc.Page(nil), f.pages...), nil
}

func (f *fakeOPC) CreateTask(_ context.Context, task opc.NewTask) (opc.Task, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.createErr != nil {
		return opc.Task{}, f.createErr
	}
	f.created = append(f.created, task)
	f.nextTask++
	created := opc.Task{
		ID:           fmt.Sprintf("task-%d", f.nextTask),
		GroupID:      task.GroupID,
		Title:        task.Title,
		Detail:       task.Detail,
		Status:       "needsAction",
		DueTime:      task.DueTime,
		LinkFileID:   task.LinkedFileID,
		LinkFilePath: task.LinkedFilePath,
		LinkPageID:   task.LinkedPageID,
		LinkPage:     task.LinkedPage,
	}
	f.tasks = append(f.tasks, created)
	return created, nil
}

func (f *fakeOPC) UpdateTask(_ context.Context, update opc.TaskUpdate) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.updateErr != nil {
		return f.updateErr
	}
	f.updates = append(f.updates, update)
	for i := range f.tasks {
		if f.tasks[i].ID != update.ID {
			continue
		}
		if update.Title != nil {
			f.tasks[i].Title = *update.Title
		}
		if update.Detail != nil {
			f.tasks[i].Detail = *update.Detail
		}
		if update.Status != nil {
			f.tasks[i].Status = *update.Status
		}
		if update.DueTime != nil {
			f.tasks[i].DueTime = *update.DueTime
		}
		if update.LinkedFileID != nil {
			f.tasks[i].LinkFileID = *update.LinkedFileID
		}
		if update.LinkedFilePath != nil {
			f.tasks[i].LinkFilePath = *update.LinkedFilePath
		}
		if update.LinkedPageID != nil {
			f.tasks[i].LinkPageID = *update.LinkedPageID
		}
		if update.LinkedPageNumber != nil {
			f.tasks[i].LinkPage = *update.LinkedPageNumber
		}
		return nil
	}
	return fmt.Errorf("fake OPC: task %q not found", update.ID)
}

func (f *fakeOPC) ListTasks(_ context.Context, includeCompleted bool) ([]opc.Task, []opc.TaskGroup, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.listCalls++
	if f.listErr != nil {
		return nil, nil, f.listErr
	}
	var tasks []opc.Task
	for _, task := range f.tasks {
		if includeCompleted || !strings.EqualFold(task.Status, "completed") {
			tasks = append(tasks, task)
		}
	}
	return tasks, append([]opc.TaskGroup(nil), f.groups...), nil
}

func (f *fakeOPC) FindFile(_ context.Context, filePath string) (opc.Note, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.findCalls++
	if f.findErr != nil {
		return opc.Note{}, f.findErr
	}
	note, ok := f.files[filePath]
	if !ok {
		return opc.Note{}, fmt.Errorf("%w: %s", opc.ErrNotFound, filePath)
	}
	return note, nil
}

func (f *fakeOPC) UploadNote(_ context.Context, dir, fileName, title, markdown, reason string) (opc.Note, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.uploadErr != nil {
		return opc.Note{}, f.uploadErr
	}
	f.uploads = append(f.uploads, fakeUpload{
		Dir: dir, FileName: fileName, Title: title, Markdown: markdown, Reason: reason,
	})
	fullPath := path.Join(dir, fileName)
	if _, ok := f.files[fullPath]; ok {
		return opc.Note{}, fmt.Errorf("%w: %s", opc.ErrAlreadyExists, fullPath)
	}
	f.nextFile++
	note := opc.Note{FileID: fmt.Sprintf("file-%d", f.nextFile), Path: fullPath}
	f.files[fullPath] = note
	return note, nil
}

func (f *fakeOPC) AppendPages(_ context.Context, fileID, markdown, reason string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.appendErr != nil {
		return f.appendErr
	}
	f.appends = append(f.appends, fakeAppend{FileID: fileID, Markdown: markdown, Reason: reason})
	return nil
}

func (f *fakeOPC) setPages(pages []opc.Page) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.pages = append([]opc.Page(nil), pages...)
}

func (f *fakeOPC) setGroups(groups []opc.TaskGroup) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.groups = append([]opc.TaskGroup(nil), groups...)
}

func (f *fakeOPC) listCallCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.listCalls
}

func (f *fakeOPC) completeTask(id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for i := range f.tasks {
		if f.tasks[i].ID == id {
			f.tasks[i].Status = "completed"
		}
	}
}

func (f *fakeOPC) mutateTask(id string, mutate func(*opc.Task)) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for i := range f.tasks {
		if f.tasks[i].ID == id {
			mutate(&f.tasks[i])
			return true
		}
	}
	return false
}

func (f *fakeOPC) taskByID(id string) (opc.Task, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, task := range f.tasks {
		if task.ID == id {
			return task, true
		}
	}
	return opc.Task{}, false
}

func (f *fakeOPC) createdTasks() []opc.NewTask {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]opc.NewTask(nil), f.created...)
}

func (f *fakeOPC) taskUpdates() []opc.TaskUpdate {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]opc.TaskUpdate(nil), f.updates...)
}

func (f *fakeOPC) outboxText() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var b strings.Builder
	for _, upload := range f.uploads {
		b.WriteString(upload.Markdown)
	}
	for _, append := range f.appends {
		b.WriteString(append.Markdown)
	}
	return b.String()
}

type fakeCompleter struct {
	mu    sync.Mutex
	calls int
	reply func(call int, user string) (string, error)
}

func (f *fakeCompleter) Complete(ctx context.Context, _, user string, _ json.RawMessage, _ string) (string, error) {
	f.mu.Lock()
	f.calls++
	call := f.calls
	f.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return "", err
	}
	return f.reply(call, user)
}

func (f *fakeCompleter) callCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls
}

type fakeCalendar struct {
	mu     sync.Mutex
	events map[string]caldav.Event
	etags  map[string]string
	puts   []fakePut
	next   int
	putErr error
}

type fakePut struct {
	Event   caldav.Event
	IfMatch string
}

func newFakeCalendar() *fakeCalendar {
	return &fakeCalendar{events: map[string]caldav.Event{}, etags: map[string]string{}}
}

func (f *fakeCalendar) PutEvent(_ context.Context, event caldav.Event, ifMatch string) (string, string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.puts = append(f.puts, fakePut{Event: event, IfMatch: ifMatch})
	if f.putErr != nil {
		return "", "", f.putErr
	}

	currentETag, exists := f.etags[event.UID]
	if (ifMatch == "" && exists) || (ifMatch != "" && (!exists || ifMatch != currentETag)) {
		return "", "", caldav.ErrPreconditionFailed
	}
	f.events[event.UID] = event
	f.next++
	etag := fmt.Sprintf("etag-%d", f.next)
	f.etags[event.UID] = etag
	return "/calendars/events/" + event.UID + ".ics", etag, nil
}

func (f *fakeCalendar) setETag(uid, etag string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.etags[uid] = etag
}

func (f *fakeCalendar) event(uid string) (caldav.Event, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	event, ok := f.events[uid]
	return event, ok
}

func (f *fakeCalendar) putCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.puts)
}

func (f *fakeCalendar) lastPut() fakePut {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.puts[len(f.puts)-1]
}

type safeBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *safeBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *safeBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func (b *safeBuffer) errorCount() int {
	return strings.Count(b.String(), "level=ERROR")
}

type fixture struct {
	opc   *fakeOPC
	cal   *fakeCalendar
	llm   *fakeCompleter
	store *state.Store
	logs  *safeBuffer
	loc   *time.Location
	now   time.Time
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	store, err := state.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open state store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	loc, err := time.LoadLocation("Australia/Sydney")
	if err != nil {
		t.Fatalf("load Sydney location: %v", err)
	}
	return &fixture{
		opc:   newFakeOPC(),
		cal:   newFakeCalendar(),
		llm:   &fakeCompleter{},
		store: store,
		logs:  &safeBuffer{},
		loc:   loc,
		now:   time.Date(2026, time.December, 5, 10, 0, 0, 0, loc),
	}
}

func (f *fixture) pipeline(t *testing.T, mutate func(*Options)) *Pipeline {
	t.Helper()
	if f.llm.reply == nil {
		t.Fatal("fake completer reply is not set")
	}
	opts := Options{
		OPC:           f.opc,
		LLM:           f.llm,
		Calendar:      f.cal,
		Store:         f.store,
		Loc:           f.loc,
		MinConfidence: 0.7,
		Outbox:        Outbox{Dir: "/NOTE", FileName: "Supernote Bridge.note"},
		Now:           func() time.Time { return f.now },
		Logger:        slog.New(slog.NewTextHandler(f.logs, nil)),
	}
	if mutate != nil {
		mutate(&opts)
	}
	return New(opts)
}

func (f *fixture) items(t *testing.T, fileID, pageID string) []state.Item {
	t.Helper()
	items, err := f.store.ItemsByPage(context.Background(), fileID, pageID)
	if err != nil {
		t.Fatalf("read items for %s/%s: %v", fileID, pageID, err)
	}
	return items
}

func (f *fixture) itemForQuote(t *testing.T, fileID, pageID, quote string) state.Item {
	t.Helper()
	for _, item := range f.items(t, fileID, pageID) {
		if item.Quote == quote {
			return item
		}
	}
	t.Fatalf("no item with quote %q on %s/%s", quote, fileID, pageID)
	return state.Item{}
}

func (f *fixture) pageHash(t *testing.T, fileID, pageID string) (string, bool) {
	t.Helper()
	hash, ok, err := f.store.PageHash(context.Background(), fileID, pageID)
	if err != nil {
		t.Fatalf("read page hash: %v", err)
	}
	return hash, ok
}

func (f *fixture) actions(t *testing.T, kind string) []state.Action {
	t.Helper()
	actions, err := f.store.RecentActions(context.Background(), 500)
	if err != nil {
		t.Fatalf("read actions: %v", err)
	}
	var matching []state.Action
	for _, action := range actions {
		if action.Kind == kind {
			matching = append(matching, action)
		}
	}
	return matching
}

func taskItem(text, quote string, confidence float64, extra map[string]any) map[string]any {
	item := map[string]any{
		"kind":       "task",
		"text":       text,
		"quote":      quote,
		"confidence": confidence,
	}
	for key, value := range extra {
		item[key] = value
	}
	return item
}

func eventItem(text, quote string, confidence float64, extra map[string]any) map[string]any {
	item := map[string]any{
		"kind":       "event",
		"text":       text,
		"quote":      quote,
		"confidence": confidence,
	}
	for key, value := range extra {
		item[key] = value
	}
	return item
}

func replyJSON(t *testing.T, items ...map[string]any) string {
	t.Helper()
	encoded, err := json.Marshal(map[string]any{"items": items})
	if err != nil {
		t.Fatalf("encode model reply: %v", err)
	}
	return string(encoded)
}

func cancelledReply(ctx context.Context, cancel context.CancelFunc) func(int, string) (string, error) {
	return func(int, string) (string, error) {
		cancel()
		return "", ctx.Err()
	}
}
