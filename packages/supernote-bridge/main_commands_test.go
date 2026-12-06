package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/caldav"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/config"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/pipeline"
)

func discardLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func testCommandConfig() config.Config {
	return config.Config{
		CalendarName: "Supernote",
		TaskListName: "Supernote Tasks",
		CalDAV:       config.CalDAVConfig{URL: "https://caldav.example.com", User: "owner@example.com", Password: "secret"},
		LLM:          config.LLMConfig{BaseURL: "https://llm.example.com/v1", Model: "test-model", StructuredOutput: "json_object"},
	}
}

type fakeOPC struct {
	tasks []opc.Task
	err   error
}

func (f *fakeOPC) ListTasks(context.Context, bool) ([]opc.Task, []opc.TaskGroup, error) {
	return f.tasks, nil, f.err
}

type fakeLLM struct {
	reply      string
	err        error
	calls      int
	schema     json.RawMessage
	schemaName string
}

func (f *fakeLLM) Complete(_ context.Context, _, _ string, schema json.RawMessage, schemaName string) (string, error) {
	f.calls++
	f.schema = schema
	f.schemaName = schemaName
	return f.reply, f.err
}

type fakeObject struct {
	data string
	etag string
}

type fakeCalDAV struct {
	home           string
	homeErr        error
	collections    map[string]caldav.Collection
	objects        map[string]fakeObject
	nextETag       int
	failUpdatesFor string
	titles         []string
}

func newFakeCalDAV() *fakeCalDAV {
	return &fakeCalDAV{
		home:        "/calendars/owner/",
		collections: make(map[string]caldav.Collection),
		objects:     make(map[string]fakeObject),
	}
}

func (f *fakeCalDAV) CalendarHome(context.Context) (string, error) {
	if f.homeErr != nil {
		return "", f.homeErr
	}
	return f.home, nil
}

func (f *fakeCalDAV) EnsureCollection(_ context.Context, name string, components []string) (caldav.Collection, error) {
	if col, ok := f.collections[name]; ok {
		return col, nil
	}
	slug := strings.ReplaceAll(strings.ToLower(name), " ", "-")
	col := caldav.Collection{
		Href:       strings.TrimSuffix(f.home, "/") + "/" + slug + "/",
		Name:       name,
		Components: components,
	}
	f.collections[name] = col
	return col, nil
}

func (f *fakeCalDAV) List(_ context.Context, col caldav.Collection) ([]caldav.Object, error) {
	prefix := strings.TrimSuffix(col.Href, "/") + "/"
	var objects []caldav.Object
	for href, object := range f.objects {
		if strings.HasPrefix(href, prefix) {
			objects = append(objects, caldav.Object{Href: href, ETag: object.etag, Data: object.data})
		}
	}
	return objects, nil
}

func (f *fakeCalDAV) Put(_ context.Context, col caldav.Collection, uid, data, ifMatch string) (string, error) {
	href := doctorObjectHref(col, uid)
	existing, exists := f.objects[href]
	if ifMatch == "" {
		if exists {
			return "", caldav.ErrPreconditionFailed
		}
	} else if !exists || existing.etag != ifMatch {
		return "", caldav.ErrPreconditionFailed
	}
	if ifMatch != "" && f.failUpdatesFor != "" && strings.Contains(data, "BEGIN:"+f.failUpdatesFor) {
		return "", errors.New("fake update failure")
	}

	switch {
	case strings.Contains(data, "BEGIN:VEVENT"):
		event, err := caldav.ParseEvent(data)
		if err != nil {
			return "", err
		}
		f.titles = append(f.titles, event.Summary)
	case strings.Contains(data, "BEGIN:VTODO"):
		todo, err := caldav.ParseTodo(data)
		if err != nil {
			return "", err
		}
		f.titles = append(f.titles, todo.Summary)
	}

	f.nextETag++
	etag := fmt.Sprintf("\"etag-%d\"", f.nextETag)
	f.objects[href] = fakeObject{data: data, etag: etag}
	return etag, nil
}

func (f *fakeCalDAV) Delete(_ context.Context, href, ifMatch string) error {
	object, ok := f.objects[href]
	if !ok {
		return caldav.ErrNotFound
	}
	if ifMatch != "" && object.etag != ifMatch {
		return caldav.ErrPreconditionFailed
	}
	delete(f.objects, href)
	return nil
}

func TestRunDoctorChecksAllPassAndCleansUp(t *testing.T) {
	cal := newFakeCalDAV()
	completer := &fakeLLM{reply: `{"ok": true}`}
	deps := doctorDeps{
		OPC:    &fakeOPC{tasks: []opc.Task{{ID: "1"}, {ID: "2"}}},
		CalDAV: cal,
		LLM:    completer,
		Now:    func() time.Time { return time.Date(2026, 12, 5, 9, 0, 0, 0, time.UTC) },
	}
	var out bytes.Buffer
	if !runDoctorChecks(context.Background(), testCommandConfig(), deps, &out) {
		t.Fatalf("runDoctorChecks failed:\n%s", out.String())
	}

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 5 {
		t.Fatalf("doctor printed %d lines, want 5:\n%s", len(lines), out.String())
	}
	for _, line := range lines {
		if !strings.HasPrefix(line, "PASS ") {
			t.Fatalf("doctor line is not PASS:\n%s", out.String())
		}
	}
	if !strings.Contains(lines[0], "opc mcp: reachable (2 open task(s))") {
		t.Errorf("opc line = %q", lines[0])
	}
	if !strings.Contains(lines[1], "calendar home /calendars/owner/") {
		t.Errorf("discovery line = %q", lines[1])
	}
	if len(cal.objects) != 0 {
		t.Fatalf("doctor left %d test object(s) behind: %v", len(cal.objects), cal.objects)
	}
	if len(cal.titles) != 4 {
		t.Fatalf("recorded titles = %v, want two creates and two updates", cal.titles)
	}
	for _, title := range cal.titles {
		if !strings.HasPrefix(title, doctorPrefix) {
			t.Errorf("test object title %q does not start with %q", title, doctorPrefix)
		}
	}
	if completer.calls != 1 {
		t.Errorf("LLM calls = %d, want 1", completer.calls)
	}
	if len(completer.schema) == 0 || completer.schemaName == "" {
		t.Error("doctor did not pass a structured-output schema and name to the LLM")
	}
}

func TestRunDoctorChecksCleansUpWhenCalendarUpdateFails(t *testing.T) {
	cal := newFakeCalDAV()
	cal.failUpdatesFor = "VEVENT"
	deps := doctorDeps{
		OPC:    &fakeOPC{},
		CalDAV: cal,
		LLM:    &fakeLLM{reply: `{"ok": true}`},
		Now:    time.Now,
	}
	var out bytes.Buffer
	if runDoctorChecks(context.Background(), testCommandConfig(), deps, &out) {
		t.Fatalf("runDoctorChecks succeeded despite the update failure:\n%s", out.String())
	}
	if !strings.Contains(out.String(), "FAIL calendar: update test event: fake update failure") {
		t.Fatalf("calendar failure was not reported:\n%s", out.String())
	}
	if !strings.Contains(out.String(), "PASS task list:") {
		t.Fatalf("doctor stopped before the task list check:\n%s", out.String())
	}
	if len(cal.objects) != 0 {
		t.Fatalf("failed calendar check left %d object(s) behind: %v", len(cal.objects), cal.objects)
	}
}

func TestRunDoctorChecksCleansUpWhenLaterLLMFails(t *testing.T) {
	cal := newFakeCalDAV()
	deps := doctorDeps{
		OPC:    &fakeOPC{},
		CalDAV: cal,
		LLM:    &fakeLLM{reply: "not json"},
		Now:    time.Now,
	}
	var out bytes.Buffer
	if runDoctorChecks(context.Background(), testCommandConfig(), deps, &out) {
		t.Fatalf("runDoctorChecks succeeded with an invalid LLM reply:\n%s", out.String())
	}
	if !strings.Contains(out.String(), "FAIL llm: parse reply") {
		t.Fatalf("LLM failure was not reported:\n%s", out.String())
	}
	if len(cal.objects) != 0 {
		t.Fatalf("doctor left %d object(s) behind after the LLM failure: %v", len(cal.objects), cal.objects)
	}
}

func TestRunDoctorChecksReportsOPCFailureAndKeepsChecking(t *testing.T) {
	cal := newFakeCalDAV()
	deps := doctorDeps{
		OPC:    &fakeOPC{err: errors.New("mcp unavailable")},
		CalDAV: cal,
		LLM:    &fakeLLM{reply: `{"ok": true}`},
		Now:    time.Now,
	}
	var out bytes.Buffer
	if runDoctorChecks(context.Background(), testCommandConfig(), deps, &out) {
		t.Fatalf("runDoctorChecks succeeded despite the OPC failure:\n%s", out.String())
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 5 {
		t.Fatalf("doctor printed %d lines, want 5:\n%s", len(lines), out.String())
	}
	if !strings.HasPrefix(lines[0], "FAIL opc mcp: mcp unavailable") {
		t.Fatalf("opc line = %q", lines[0])
	}
	if len(cal.objects) != 0 {
		t.Fatalf("doctor left %d object(s) behind: %v", len(cal.objects), cal.objects)
	}
}

func TestEnsureCollectionsPrintsNamesAndHrefs(t *testing.T) {
	cal := newFakeCalDAV()
	var out bytes.Buffer
	if err := ensureCollections(context.Background(), testCommandConfig(), cal, &out); err != nil {
		t.Fatalf("ensureCollections: %v", err)
	}
	text := out.String()
	if !strings.Contains(text, `calendar "Supernote": /calendars/owner/supernote/`) {
		t.Errorf("output does not name the calendar and href:\n%s", text)
	}
	if !strings.Contains(text, `task list "Supernote Tasks": /calendars/owner/supernote-tasks/`) {
		t.Errorf("output does not name the task list and href:\n%s", text)
	}
}

func TestRunHelpDoesNotLoadConfig(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run(context.Background(), []string{"--help"}, &stdout, &stderr,
		func(string) string { panic("getenv must not be called for --help") }, discardLogger())
	if code != 0 {
		t.Fatalf("exit code = %d, want 0", code)
	}
	if !strings.Contains(stdout.String(), "Usage: supernote-bridge") || !strings.Contains(stdout.String(), "doctor") {
		t.Fatalf("usage output = %q", stdout.String())
	}
	if stderr.Len() != 0 {
		t.Fatalf("stderr = %q, want empty", stderr.String())
	}
}

func TestRunWithoutArgsDefaultsToServe(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run(context.Background(), nil, &stdout, &stderr,
		func(string) string { return "" }, discardLogger())
	if code != 1 {
		t.Fatalf("exit code = %d, want 1 for the missing required environment", code)
	}
}

func TestRunUnknownCommand(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run(context.Background(), []string{"frobnicate"}, &stdout, &stderr,
		func(string) string { return "" }, discardLogger())
	if code != 2 {
		t.Fatalf("exit code = %d, want 2", code)
	}
	if !strings.Contains(stderr.String(), "unknown command") {
		t.Fatalf("stderr = %q", stderr.String())
	}
}

type fakeNotebooks struct {
	ids   map[string]string
	calls []string
}

func (f *fakeNotebooks) FindNotebook(_ context.Context, name string) (opc.Note, error) {
	id, ok := f.ids[name]
	if !ok {
		return opc.Note{}, fmt.Errorf("%w: %s", opc.ErrNotFound, name)
	}
	return opc.Note{FileID: id, Path: name}, nil
}

func (f *fakeNotebooks) Baseline(_ context.Context, fileID string, keepLast int) (pipeline.BaselineResult, error) {
	f.calls = append(f.calls, fmt.Sprintf("%s/%d", fileID, keepLast))
	return pipeline.BaselineResult{Marked: 3, Kept: keepLast}, nil
}

func TestBaselineNotebooksUsesEachNotebookAndKeepLast(t *testing.T) {
	f := &fakeNotebooks{ids: map[string]string{"DAILY.note": "11", "WORK.note": "22"}}
	var out bytes.Buffer
	if err := baselineNotebooks(context.Background(), []string{"DAILY.note", "WORK.note"}, 2, f, f, &out); err != nil {
		t.Fatalf("baselineNotebooks: %v", err)
	}
	if strings.Join(f.calls, ",") != "11/2,22/2" {
		t.Errorf("calls = %v, want one per notebook with keep-last 2", f.calls)
	}
	if !strings.Contains(out.String(), "DAILY.note: marked 3 page(s)") {
		t.Errorf("output = %q", out.String())
	}

	err := baselineNotebooks(context.Background(), []string{"MISSING.note"}, 1, f, f, &out)
	if !errors.Is(err, opc.ErrNotFound) {
		t.Errorf("missing notebook error = %v, want ErrNotFound", err)
	}
}

func TestBaselineRejectsNegativeKeepLast(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := runBaseline(context.Background(), []string{"--keep-last", "-1"}, &stdout, &stderr,
		func(string) string { panic("getenv must not be called") }, discardLogger())
	if code != 2 {
		t.Errorf("exit code = %d, want 2", code)
	}
}

func TestNewLoggerLevel(t *testing.T) {
	cases := []struct {
		level     string
		wantDebug bool
		wantErr   bool
	}{
		{level: "", wantDebug: false},
		{level: "info", wantDebug: false},
		{level: "DEBUG", wantDebug: true},
		{level: "verbose", wantErr: true},
	}
	for _, tc := range cases {
		var out bytes.Buffer
		logger, err := newLogger(func(string) string { return tc.level }, &out)
		if tc.wantErr {
			if err == nil || !strings.Contains(err.Error(), envLogLevel) {
				t.Fatalf("level %q: error = %v", tc.level, err)
			}
			continue
		}
		if err != nil {
			t.Fatalf("level %q: %v", tc.level, err)
		}
		logger.Debug("probe")
		if got := strings.Contains(out.String(), "probe"); got != tc.wantDebug {
			t.Fatalf("level %q: debug line logged = %v, want %v", tc.level, got, tc.wantDebug)
		}
	}
}
