package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/caldav"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/config"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/llm"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
)

const doctorPrefix = "supernote-bridge doctor"

var (
	errCalDAVDisabled = errors.New("CalDAV is disabled; set SUPERNOTE_BRIDGE_CALDAV_USER and SUPERNOTE_BRIDGE_CALDAV_PASSWORD_FILE")
	errLLMDisabled    = errors.New("LLM is disabled; set SUPERNOTE_BRIDGE_LLM_BASE_URL and SUPERNOTE_BRIDGE_LLM_MODEL")
)

var doctorSchema = json.RawMessage(`{
  "type": "object",
  "properties": {"ok": {"type": "boolean"}},
  "required": ["ok"],
  "additionalProperties": false
}`)

type taskLister interface {
	ListTasks(ctx context.Context, includeCompleted bool) ([]opc.Task, []opc.TaskGroup, error)
}

type collectionEnsurer interface {
	EnsureCollection(ctx context.Context, name string, components []string) (caldav.Collection, error)
}

type caldavDoctor interface {
	collectionEnsurer
	CalendarHome(ctx context.Context) (string, error)
	List(ctx context.Context, col caldav.Collection) ([]caldav.Object, error)
	Put(ctx context.Context, col caldav.Collection, uid, data, ifMatch string) (string, error)
	Delete(ctx context.Context, href, ifMatch string) error
}

type llmCompleter interface {
	Complete(ctx context.Context, system, user string, schema json.RawMessage, schemaName string) (string, error)
}

type doctorDeps struct {
	OPC    taskLister
	CalDAV caldavDoctor
	LLM    llmCompleter
	Now    func() time.Time
}

func runInit(ctx context.Context, stdout io.Writer, getenv func(string) string, logger *slog.Logger) int {
	cfg, err := config.Load(getenv)
	if err != nil {
		logger.Error("supernote-bridge init failed", "error", err)
		return 1
	}
	if !cfg.CalDAV.Enabled() {
		logger.Error("supernote-bridge init failed", "error", errCalDAVDisabled)
		return 1
	}
	client := caldav.NewClient(cfg.CalDAV.URL, cfg.CalDAV.User, cfg.CalDAV.Password, &http.Client{Timeout: 30 * time.Second})
	if err := ensureCollections(ctx, cfg, client, stdout); err != nil {
		logger.Error("supernote-bridge init failed", "error", err)
		return 1
	}
	return 0
}

func ensureCollections(ctx context.Context, cfg config.Config, client collectionEnsurer, out io.Writer) error {
	calendar, err := client.EnsureCollection(ctx, cfg.CalendarName, []string{"VEVENT"})
	if err != nil {
		return fmt.Errorf("ensure calendar %q: %w", cfg.CalendarName, err)
	}
	taskList, err := client.EnsureCollection(ctx, cfg.TaskListName, []string{"VTODO"})
	if err != nil {
		return fmt.Errorf("ensure task list %q: %w", cfg.TaskListName, err)
	}
	fmt.Fprintf(out, "calendar %q: %s\n", calendar.Name, calendar.Href)
	fmt.Fprintf(out, "task list %q: %s\n", taskList.Name, taskList.Href)
	return nil
}

func runDoctor(ctx context.Context, stdout io.Writer, getenv func(string) string, logger *slog.Logger) int {
	cfg, err := config.Load(getenv)
	if err != nil {
		logger.Error("supernote-bridge doctor failed", "error", err)
		return 1
	}

	deps := doctorDeps{
		OPC: opc.NewClient(cfg.OPC.MCPURL, cfg.OPC.APIKey, &http.Client{Timeout: 30 * time.Second}),
		Now: time.Now,
	}
	if cfg.CalDAV.Enabled() {
		deps.CalDAV = caldav.NewClient(cfg.CalDAV.URL, cfg.CalDAV.User, cfg.CalDAV.Password, &http.Client{Timeout: 30 * time.Second})
	}
	if cfg.LLM.Enabled() {
		deps.LLM = llm.NewClient(cfg.LLM.BaseURL, cfg.LLM.Model, cfg.LLM.APIKey,
			llm.Mode(cfg.LLM.StructuredOutput), &http.Client{Timeout: 120 * time.Second})
	}
	if !runDoctorChecks(ctx, cfg, deps, stdout) {
		return 1
	}
	return 0
}

func runDoctorChecks(ctx context.Context, cfg config.Config, deps doctorDeps, out io.Writer) bool {
	ok := true
	step := func(name string, check func(context.Context) (string, error)) {
		detail, err := check(ctx)
		if err != nil {
			fmt.Fprintf(out, "FAIL %s: %v\n", name, err)
			ok = false
			return
		}
		fmt.Fprintf(out, "PASS %s: %s\n", name, detail)
	}
	now := deps.Now
	if now == nil {
		now = time.Now
	}

	step("opc mcp", func(ctx context.Context) (string, error) {
		if deps.OPC == nil {
			return "", errors.New("OPC client is not configured")
		}
		tasks, _, err := deps.OPC.ListTasks(ctx, false)
		if err != nil {
			return "", err
		}
		return fmt.Sprintf("reachable (%d open task(s))", len(tasks)), nil
	})

	step("caldav discovery", func(ctx context.Context) (string, error) {
		if deps.CalDAV == nil {
			return "", errCalDAVDisabled
		}
		home, err := deps.CalDAV.CalendarHome(ctx)
		if err != nil {
			return "", err
		}
		return "calendar home " + home, nil
	})

	step("calendar", func(ctx context.Context) (string, error) {
		if deps.CalDAV == nil {
			return "", errCalDAVDisabled
		}
		col, err := deps.CalDAV.EnsureCollection(ctx, cfg.CalendarName, []string{"VEVENT"})
		if err != nil {
			return "", err
		}
		if err := roundTripEvent(ctx, deps.CalDAV, col, now()); err != nil {
			return "", err
		}
		return fmt.Sprintf("%q (%s) round-trip ok", col.Name, col.Href), nil
	})

	step("task list", func(ctx context.Context) (string, error) {
		if deps.CalDAV == nil {
			return "", errCalDAVDisabled
		}
		col, err := deps.CalDAV.EnsureCollection(ctx, cfg.TaskListName, []string{"VTODO"})
		if err != nil {
			return "", err
		}
		if err := roundTripTodo(ctx, deps.CalDAV, col, now()); err != nil {
			return "", err
		}
		return fmt.Sprintf("%q (%s) round-trip ok", col.Name, col.Href), nil
	})

	step("llm", func(ctx context.Context) (string, error) {
		if deps.LLM == nil {
			return "", errLLMDisabled
		}
		reply, err := deps.LLM.Complete(ctx,
			"You are a health-check responder. Reply with only the requested JSON object.",
			`Reply with exactly the JSON object {"ok": true}.`,
			doctorSchema, "supernote_bridge_doctor")
		if err != nil {
			return "", err
		}
		var answer struct {
			OK bool `json:"ok"`
		}
		trimmed := strings.TrimSpace(reply)
		if err := json.Unmarshal([]byte(trimmed), &answer); err != nil {
			return "", fmt.Errorf("parse reply %q: %w", truncateDetail(trimmed), err)
		}
		if !answer.OK {
			return "", fmt.Errorf("reply %q did not include \"ok\": true", truncateDetail(trimmed))
		}
		return `{"ok": true}`, nil
	})

	return ok
}

func roundTripEvent(ctx context.Context, client caldavDoctor, col caldav.Collection, now time.Time) (err error) {
	uid, err := newDoctorUID()
	if err != nil {
		return err
	}
	event := caldav.Event{
		UID:     uid,
		Summary: doctorPrefix + " event",
		Start:   now,
		End:     now.Add(time.Hour),
	}
	etag, err := client.Put(ctx, col, uid, caldav.BuildEvent(event), "")
	if err != nil {
		return fmt.Errorf("create test event: %w", err)
	}
	href := doctorObjectHref(col, uid)
	deleted := false
	defer func() {
		if deleted {
			return
		}
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if cleanupErr := deleteDoctorObject(cleanupCtx, client, href, etag); cleanupErr != nil {
			err = joinCleanupError(err, cleanupErr)
		}
	}()

	found, err := findEvent(ctx, client, col, uid)
	if err != nil {
		return fmt.Errorf("read back test event: %w", err)
	}
	href = found.Href
	etag = found.ETag

	event.Summary = doctorPrefix + " event updated"
	event.Sequence = 1
	etag, err = client.Put(ctx, col, uid, caldav.BuildEvent(event), found.ETag)
	if err != nil {
		return fmt.Errorf("update test event: %w", err)
	}
	if etag == "" {
		updated, err := findEvent(ctx, client, col, uid)
		if err != nil {
			return fmt.Errorf("read back updated test event: %w", err)
		}
		href = updated.Href
		etag = updated.ETag
	}

	if err := client.Delete(ctx, href, etag); err != nil {
		return fmt.Errorf("delete test event: %w", err)
	}
	deleted = true
	return nil
}

func roundTripTodo(ctx context.Context, client caldavDoctor, col caldav.Collection, now time.Time) (err error) {
	uid, err := newDoctorUID()
	if err != nil {
		return err
	}
	todo := caldav.Todo{
		UID:          uid,
		Summary:      doctorPrefix + " task",
		Status:       "NEEDS-ACTION",
		LastModified: now,
	}
	etag, err := client.Put(ctx, col, uid, caldav.BuildTodo(todo), "")
	if err != nil {
		return fmt.Errorf("create test task: %w", err)
	}
	href := doctorObjectHref(col, uid)
	deleted := false
	defer func() {
		if deleted {
			return
		}
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if cleanupErr := deleteDoctorObject(cleanupCtx, client, href, etag); cleanupErr != nil {
			err = joinCleanupError(err, cleanupErr)
		}
	}()

	found, err := findTodo(ctx, client, col, uid)
	if err != nil {
		return fmt.Errorf("read back test task: %w", err)
	}
	href = found.Href
	etag = found.ETag

	todo.Summary = doctorPrefix + " task updated"
	todo.Sequence = 1
	todo.LastModified = now.Add(time.Second)
	etag, err = client.Put(ctx, col, uid, caldav.BuildTodo(todo), found.ETag)
	if err != nil {
		return fmt.Errorf("update test task: %w", err)
	}
	if etag == "" {
		updated, err := findTodo(ctx, client, col, uid)
		if err != nil {
			return fmt.Errorf("read back updated test task: %w", err)
		}
		href = updated.Href
		etag = updated.ETag
	}

	if err := client.Delete(ctx, href, etag); err != nil {
		return fmt.Errorf("delete test task: %w", err)
	}
	deleted = true
	return nil
}

func findEvent(ctx context.Context, client caldavDoctor, col caldav.Collection, uid string) (caldav.Object, error) {
	objects, err := client.List(ctx, col)
	if err != nil {
		return caldav.Object{}, err
	}
	for _, object := range objects {
		event, err := caldav.ParseEvent(object.Data)
		if err == nil && event.UID == uid {
			return object, nil
		}
	}
	return caldav.Object{}, fmt.Errorf("event %q was not returned by the calendar list", uid)
}

func findTodo(ctx context.Context, client caldavDoctor, col caldav.Collection, uid string) (caldav.Object, error) {
	objects, err := client.List(ctx, col)
	if err != nil {
		return caldav.Object{}, err
	}
	for _, object := range objects {
		todo, err := caldav.ParseTodo(object.Data)
		if err == nil && todo.UID == uid {
			return object, nil
		}
	}
	return caldav.Object{}, fmt.Errorf("task %q was not returned by the task list", uid)
}

func deleteDoctorObject(ctx context.Context, client caldavDoctor, href, etag string) error {
	err := client.Delete(ctx, href, etag)
	if err == nil || errors.Is(err, caldav.ErrNotFound) {
		return nil
	}
	if etag != "" && errors.Is(err, caldav.ErrPreconditionFailed) {
		err = client.Delete(ctx, href, "")
		if err == nil || errors.Is(err, caldav.ErrNotFound) {
			return nil
		}
	}
	return err
}

func joinCleanupError(err, cleanupErr error) error {
	if err == nil {
		return fmt.Errorf("clean up test object: %w", cleanupErr)
	}
	return fmt.Errorf("%w (clean up test object: %v)", err, cleanupErr)
}

func doctorObjectHref(col caldav.Collection, uid string) string {
	return strings.TrimSuffix(col.Href, "/") + "/" + url.PathEscape(uid) + ".ics"
}

func newDoctorUID() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", fmt.Errorf("generate test object UID: %w", err)
	}
	return hex.EncodeToString(raw[:]) + "@supernote-bridge.doctor", nil
}

func truncateDetail(text string) string {
	const limit = 200
	if len(text) <= limit {
		return text
	}
	return text[:limit] + "..."
}

func printUsage(out io.Writer) {
	fmt.Fprint(out, `Usage: supernote-bridge [command]

Commands:
  serve   Run the webhook server and worker (default)
  init    Create the Fastmail calendar and task list when missing
  doctor  Run live OPC, CalDAV, calendar, task list, and LLM checks
  baseline  Mark existing pages in watched folders as handled so only new edits are processed
  tasksync  Inspect or approve pending VTODO deletions, then run one task-sync pass
  wiki    Create the weekly wiki-steward request for the webhook subscribers
  eval    Score a labelled extraction case file against a live LLM endpoint

Run "supernote-bridge <command> --help" for command details.
`)
}

func printCommandHelp(out io.Writer, command string) {
	switch command {
	case "serve":
		fmt.Fprint(out, `Usage: supernote-bridge [serve]

Serve the OPC webhook and process completed notebooks. The command reads the
same environment as the systemd unit and has no flags.
`)
	case "init":
		fmt.Fprint(out, `Usage: supernote-bridge init

Create the configured Fastmail calendar and task list when they do not exist,
then print their names and hrefs. Reads the same environment as the systemd
unit; CalDAV must be configured.
`)
	case "doctor":
		fmt.Fprint(out, `Usage: supernote-bridge doctor

Run live checks against OPC MCP, CalDAV discovery, the event calendar, the task
list, and the LLM. Prints one PASS or FAIL line per step and exits non-zero when
any step fails. Reads the same environment as the systemd unit.
`)
	case "baseline":
		fmt.Fprint(out, `Usage: supernote-bridge baseline [--keep-last N]

Record the current text of every page in every .note notebook under the watched
folders as already handled, without calling the model or writing to OPC or
Fastmail, so only pages written or edited afterwards become tasks and events.
The old outbox notebook is always skipped, as are folders and files excluded by
SUPERNOTE_BRIDGE_EXCLUDE_PATHS. Pages that already have a stored hash are left
alone. The newest N non-blank pages of each notebook (default 1) are not marked,
so they are processed on the notebook's next change; --keep-last 0 marks every
page. Reads the same environment as the systemd unit.
`)
	case "tasksync":
		fmt.Fprint(out, `Usage: supernote-bridge tasksync (--dry-run | --confirm-deletions N)

Run one task-sync pass, or inspect the VTODO deletions waiting for approval.
--dry-run prints the number of mapped OPC tasks that no longer exist, their OPC
task IDs, and the automatic deletion limit, without changing anything.
--confirm-deletions N runs one pass with the deletion limit raised to exactly
N. It refuses before writing anything when more than N deletions are pending,
so N must be the count reported by --dry-run. Reads the same environment as the
systemd unit; CalDAV is required to apply a pass.
`)
	case "wiki":
		fmt.Fprint(out, `Usage: supernote-bridge wiki

Create one wiki request for the weekly wiki steward. The bridge's webhook worker
delivers it to every configured subscriber, which starts an agent thread. If a
wiki request is already open or claimed and less than six days old, print it and
create nothing. An older request is marked failed and replaced, so a dead agent
run cannot block later weeks. Reads the same environment as the systemd unit and
needs at least one webhook subscriber.
`)
	case "eval":
		fmt.Fprint(out, `Usage: supernote-bridge eval --cases FILE [options]

Run the real extraction prompt over a labelled private case file and print
per-case pass/fail, false positives, false negatives, and confidence. The case
file supplies page text, a date, expected task/event quotes, and optional
labelled-No patterns. This command makes network calls to the configured
OpenAI-compatible endpoint.

Options:
  --base-url URL             OpenAI-compatible base URL (default SUPERNOTE_BRIDGE_LLM_BASE_URL)
  --model NAME               model name (default SUPERNOTE_BRIDGE_LLM_MODEL)
  --api-key-file FILE        API key file (default SUPERNOTE_BRIDGE_LLM_API_KEY_FILE)
  --api-key-env NAME         API key environment variable when no file is set
                             (default SUPERNOTE_BRIDGE_LLM_API_KEY)
  --structured-output MODE   none, json_object, or json_schema (default none)
  --timezone TZ              relative-date timezone (default SUPERNOTE_BRIDGE_TIMEZONE or Australia/Sydney)
`)
	default:
		printUsage(out)
	}
}
