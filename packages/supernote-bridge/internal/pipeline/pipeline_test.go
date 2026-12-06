package pipeline

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

func proposalText(records []proposalRecord) string {
	var b strings.Builder
	for _, record := range records {
		fmt.Fprintf(&b, "%s %s %s %s\n", record.Kind, record.Text, record.Quote, record.HeldBack)
	}
	return b.String()
}

func TestUnchangedPageSkipsModelAndEditedPageReextracts(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "buy milk\nnothing else", Date: "2026-12-05",
	}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t, taskItem("Buy milk", "buy milk", 0.95, nil)), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()

	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("first HandleFile() error = %v", err)
	}
	if got := f.llm.callCount(); got != 1 {
		t.Fatalf("model calls after first run = %d, want 1", got)
	}
	firstHash, ok := f.pageHash(t, "file-1", "p1")
	if !ok {
		t.Fatal("page hash was not stored after a successful page")
	}
	firstItem := f.itemForQuote(t, "file-1", "p1", "buy milk")

	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("second HandleFile() error = %v", err)
	}
	if got := f.llm.callCount(); got != 1 {
		t.Errorf("model calls after unchanged re-run = %d, want 1", got)
	}
	if hash, _ := f.pageHash(t, "file-1", "p1"); hash != firstHash {
		t.Errorf("page hash changed on unchanged re-run: %q, want %q", hash, firstHash)
	}

	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "buy milk\nsomething new", Date: "2026-12-05",
	}})
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("third HandleFile() error = %v", err)
	}
	if got := f.llm.callCount(); got != 2 {
		t.Errorf("model calls after edit = %d, want 2", got)
	}
	items := f.items(t, "file-1", "p1")
	if len(items) != 1 {
		t.Fatalf("items after edit = %d, want 1", len(items))
	}
	if items[0].ID != firstItem.ID {
		t.Errorf("item ID changed after edit = %q, want %q", items[0].ID, firstItem.ID)
	}
}

func TestRewordedTaskUpdatesTheSameOPCTask(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "buy milk", Date: "2026-12-05",
	}})
	f.llm.reply = func(_ int, user string) (string, error) {
		if strings.Contains(user, "buy oat milk") {
			return replyJSON(t, taskItem("Buy oat milk", "buy oat milk", 0.95, map[string]any{
				"matches": f.itemForQuote(t, "file-1", "p1", "buy milk").ID,
			})), nil
		}
		return replyJSON(t, taskItem("Buy milk", "buy milk", 0.95, nil)), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()

	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("first HandleFile() error = %v", err)
	}
	first := f.itemForQuote(t, "file-1", "p1", "buy milk")
	if first.OPCTaskID == "" {
		t.Fatal("task was not written to OPC")
	}

	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "buy oat milk", Date: "2026-12-05",
	}})
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("second HandleFile() error = %v", err)
	}

	if created := f.opc.createdTasks(); len(created) != 1 {
		t.Errorf("created tasks = %d, want 1; a reworded line must not create a second task", len(created))
	}
	updates := f.opc.taskUpdates()
	if len(updates) != 1 {
		t.Fatalf("task updates = %d, want 1", len(updates))
	}
	update := updates[0]
	if update.ID != first.OPCTaskID {
		t.Errorf("updated task ID = %q, want %q", update.ID, first.OPCTaskID)
	}
	if update.Title == nil || *update.Title != "Buy oat milk" {
		t.Errorf("updated title = %v, want Buy oat milk", update.Title)
	}
	if update.Status != nil {
		t.Errorf("update touched status: %v", *update.Status)
	}
	if update.LinkedFileID != nil || update.LinkedFilePath != nil ||
		update.LinkedPageID != nil || update.LinkedPageNumber != nil {
		t.Errorf("update touched an intact link: %+v", update)
	}
	items := f.items(t, "file-1", "p1")
	if len(items) != 1 {
		t.Fatalf("items after reword = %d, want 1", len(items))
	}
	if items[0].ID != first.ID {
		t.Errorf("item ID after reword = %q, want %q", items[0].ID, first.ID)
	}
	if items[0].Text != "Buy oat milk" {
		t.Errorf("item text = %q, want Buy oat milk", items[0].Text)
	}
}

func TestCompletedOPCTaskIsNotModified(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "buy milk", Date: "2026-12-05",
	}})
	f.llm.reply = func(_ int, user string) (string, error) {
		if strings.Contains(user, "buy oat milk") {
			return replyJSON(t, taskItem("Buy oat milk", "buy oat milk", 0.95, map[string]any{
				"matches": f.itemForQuote(t, "file-1", "p1", "buy milk").ID,
			})), nil
		}
		return replyJSON(t, taskItem("Buy milk", "buy milk", 0.95, nil)), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()

	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("first HandleFile() error = %v", err)
	}
	first := f.itemForQuote(t, "file-1", "p1", "buy milk")
	f.opc.completeTask(first.OPCTaskID)

	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "buy oat milk", Date: "2026-12-05",
	}})
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("second HandleFile() error = %v", err)
	}

	if updates := f.opc.taskUpdates(); len(updates) != 0 {
		t.Errorf("task updates = %d, want 0 for a completed task", len(updates))
	}
	task, ok := f.opc.taskByID(first.OPCTaskID)
	if !ok {
		t.Fatalf("OPC task %q disappeared", first.OPCTaskID)
	}
	if task.Title != "Buy milk" {
		t.Errorf("completed task title = %q, want the original Buy milk", task.Title)
	}
	if !strings.EqualFold(task.Status, "completed") {
		t.Errorf("completed task status = %q, want completed", task.Status)
	}
}

func TestLowConfidenceItemsAreOnlyProposedAndShownOnce(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "buy milk\nteam meeting", Date: "2026-12-05",
	}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t,
			taskItem("Buy milk", "buy milk", 0.4, nil),
			eventItem("Team meeting", "team meeting", 0.4, map[string]any{
				"start": "2026-12-10", "all_day": true,
			}),
		), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()

	for run := 0; run < 2; run++ {
		if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
			t.Fatalf("run %d HandleFile() error = %v", run, err)
		}
	}
	if created := f.opc.createdTasks(); len(created) != 0 {
		t.Errorf("created tasks = %d, want 0 below the confidence threshold", len(created))
	}
	if updates := f.opc.taskUpdates(); len(updates) != 0 {
		t.Errorf("task updates = %d, want 0 below the confidence threshold", len(updates))
	}
	if puts := f.cal.putCount(); puts != 0 {
		t.Errorf("calendar writes = %d, want 0 below the confidence threshold", puts)
	}
	proposals := f.proposals(t)
	if len(proposals) != 2 {
		t.Fatalf("proposal records = %d, want 2 after two identical runs", len(proposals))
	}
	text := proposalText(proposals)
	for _, want := range []string{"Buy milk", "buy milk", "Team meeting", "team meeting"} {
		if !strings.Contains(text, want) {
			t.Errorf("proposals file is missing %q:\n%s", want, text)
		}
	}
}

func TestBelowThresholdItemIsProposed(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "maybe buy milk", Date: "2026-12-05",
	}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t, taskItem("Buy milk", "maybe buy milk", 0.4, nil)), nil
	}
	p := f.pipeline(t, nil)

	if err := p.HandleFile(context.Background(), "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	if created := f.opc.createdTasks(); len(created) != 0 {
		t.Errorf("created tasks = %d, want 0 below the confidence threshold", len(created))
	}
	item := f.itemForQuote(t, "file-1", "p1", "maybe buy milk")
	if item.Status != state.ItemStatusProposed {
		t.Errorf("item status = %q, want proposed", item.Status)
	}
	proposals := f.proposals(t)
	if len(proposals) != 1 {
		t.Fatalf("proposal records = %d, want 1", len(proposals))
	}
	if proposals[0].Quote != "maybe buy milk" {
		t.Errorf("proposal quote = %q, want maybe buy milk", proposals[0].Quote)
	}
}

func TestStaleEventETagLeavesTheEventUntouched(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "team meeting", Date: "2026-12-05",
	}})
	f.llm.reply = func(_ int, user string) (string, error) {
		if strings.Contains(user, "team meeting moved") {
			return replyJSON(t, eventItem("Team meeting moved", "team meeting moved", 0.9, map[string]any{
				"start":   "2026-12-10",
				"all_day": true,
				"matches": f.itemForQuote(t, "file-1", "p1", "team meeting").ID,
			})), nil
		}
		return replyJSON(t, eventItem("Team meeting", "team meeting", 0.9, map[string]any{
			"start": "2026-12-10", "all_day": true,
		})), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()

	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("first HandleFile() error = %v", err)
	}
	item := f.itemForQuote(t, "file-1", "p1", "team meeting")
	mapping, err := f.store.EventMapByItem(ctx, item.ID)
	if err != nil {
		t.Fatalf("read event map: %v", err)
	}
	if mapping.ETag == "" {
		t.Fatal("event map etag is empty")
	}
	uid := "supernote-" + item.ID + "@supernote"
	f.cal.setETag(uid, "external-edit")

	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "team meeting moved", Date: "2026-12-05",
	}})
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("second HandleFile() error = %v", err)
	}

	if puts := f.cal.putCount(); puts != 2 {
		t.Fatalf("calendar writes = %d, want 2", puts)
	}
	if got := f.cal.lastPut().IfMatch; got != mapping.ETag {
		t.Errorf("second PutEvent ifMatch = %q, want %q", got, mapping.ETag)
	}
	event, ok := f.cal.event(uid)
	if !ok {
		t.Fatalf("calendar event %q disappeared", uid)
	}
	if event.Summary != "Team meeting" {
		t.Errorf("stored event summary = %q, want the untouched Team meeting", event.Summary)
	}
	unchanged, err := f.store.EventMapByItem(ctx, item.ID)
	if err != nil {
		t.Fatalf("read event map after skip: %v", err)
	}
	if unchanged.ETag != mapping.ETag {
		t.Errorf("event map etag = %q, want unchanged %q", unchanged.ETag, mapping.ETag)
	}
	if f.logs.errorCount() != 0 {
		t.Errorf("stale etag produced an error log:\n%s", f.logs.String())
	}
}

func TestFailingPageDoesNotSetHashAndLaterPagesContinue(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{
		{ID: "p1", Index: 0, Text: "first page only", Date: "2026-12-05"},
		{ID: "p2", Index: 1, Text: "second page only", Date: "2026-12-05"},
	})
	f.llm.reply = func(_ int, user string) (string, error) {
		if strings.Contains(user, "first page only") {
			return "this is not json", nil
		}
		return replyJSON(t, taskItem("Second item", "second page only", 0.95, nil)), nil
	}
	p := f.pipeline(t, nil)

	if err := p.HandleFile(context.Background(), "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() error = %v, want nil for a per-page failure", err)
	}
	if calls := f.llm.callCount(); calls != 3 {
		t.Errorf("model calls = %d, want 3 (one retry for page 1, one for page 2)", calls)
	}
	if _, ok := f.pageHash(t, "file-1", "p1"); ok {
		t.Error("failed page 1 stored a hash")
	}
	if _, ok := f.pageHash(t, "file-1", "p2"); !ok {
		t.Error("successful page 2 did not store a hash")
	}
	if created := f.opc.createdTasks(); len(created) != 1 {
		t.Errorf("created tasks = %d, want 1 from page 2", len(created))
	}
	if got := f.logs.errorCount(); got != 1 {
		t.Errorf("error log lines = %d, want 1 for the failing page:\n%s", got, f.logs.String())
	}
}

func TestHandleFileRequiresAModel(t *testing.T) {
	f := newFixture(t)
	p := New(Options{
		OPC:   f.opc,
		Store: f.store,
		Loc:   f.loc,
		Now:   func() time.Time { return f.now },
	})
	err := p.HandleFile(context.Background(), "file-1", "/NOTE/Book.note")
	if err == nil {
		t.Fatal("HandleFile() error = nil, want a clear missing-completer error")
	}
	if !strings.Contains(err.Error(), "completer") {
		t.Errorf("error = %v, want it to name the missing completer", err)
	}
}

func TestTranscriptFailureReturnsAnError(t *testing.T) {
	f := newFixture(t)
	f.opc.transcriptErr = errors.New("transcript unavailable")
	f.llm.reply = func(int, string) (string, error) {
		t.Error("model was called after a transcript failure")
		return "", errors.New("unexpected model call")
	}
	p := f.pipeline(t, nil)

	err := p.HandleFile(context.Background(), "file-1", "/NOTE/Book.note")
	if err == nil {
		t.Fatal("HandleFile() error = nil, want a transcript error")
	}
	if !strings.Contains(err.Error(), "transcript unavailable") {
		t.Errorf("error = %v, want the transcript failure", err)
	}
	if calls := f.llm.callCount(); calls != 0 {
		t.Errorf("model calls = %d, want 0", calls)
	}
}

func TestCancelledContextReturnsAnError(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "buy milk", Date: "2026-12-05",
	}})
	ctx, cancel := context.WithCancel(context.Background())
	f.llm.reply = cancelledReply(ctx, cancel)
	p := f.pipeline(t, nil)

	err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note")
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("HandleFile() error = %v, want context.Canceled", err)
	}
	if _, ok := f.pageHash(t, "file-1", "p1"); ok {
		t.Error("cancelled page stored a hash")
	}
}

func TestExternalWriteCap(t *testing.T) {
	f := newFixture(t)
	var lines []string
	var items []map[string]any
	for i := 1; i <= 21; i++ {
		quote := fmt.Sprintf("item %d", i)
		lines = append(lines, quote)
		items = append(items, taskItem(fmt.Sprintf("Task %d", i), quote, 0.95, nil))
	}
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: strings.Join(lines, "\n"), Date: "2026-12-05",
	}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t, items...), nil
	}
	p := f.pipeline(t, nil)

	if err := p.HandleFile(context.Background(), "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	if created := f.opc.createdTasks(); len(created) != maxExternalWrites {
		t.Errorf("created tasks = %d, want %d", len(created), maxExternalWrites)
	}
	rows := f.items(t, "file-1", "p1")
	if len(rows) != 21 {
		t.Fatalf("item rows = %d, want 21", len(rows))
	}
	if capped := f.itemForQuote(t, "file-1", "p1", "item 21"); capped.Status != state.ItemStatusProposed {
		t.Errorf("item 21 status = %q, want proposed", capped.Status)
	}
	if got := f.logs.errorCount(); got != 1 {
		t.Errorf("error log lines = %d, want 1 for the write cap:\n%s", got, f.logs.String())
	}
	proposals := f.proposals(t)
	if len(proposals) != 1 {
		t.Fatalf("proposal records = %d, want 1 for the capped item", len(proposals))
	}
	if proposals[0].Quote != "item 21" || proposals[0].HeldBack != "external write limit reached" {
		t.Errorf("capped proposal = %+v, want item 21 held back by the write limit", proposals[0])
	}
}

func TestProposalsAreAppendedOnceWithoutDuplicates(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "first proposal", Date: "2026-12-05",
	}})
	f.llm.reply = func(_ int, user string) (string, error) {
		if strings.Contains(user, "second proposal") {
			return replyJSON(t,
				taskItem("First proposal", "first proposal", 0.4, map[string]any{
					"matches": f.itemForQuote(t, "file-1", "p1", "first proposal").ID,
				}),
				taskItem("Second proposal", "second proposal", 0.4, nil),
			), nil
		}
		return replyJSON(t, taskItem("First proposal", "first proposal", 0.4, nil)), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()

	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("first HandleFile() error = %v", err)
	}
	if get := len(f.proposals(t)); get != 1 {
		t.Fatalf("proposal records after first run = %d, want 1", get)
	}

	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "first proposal\nsecond proposal", Date: "2026-12-05",
	}})
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("second HandleFile() error = %v", err)
	}
	proposals := f.proposals(t)
	if len(proposals) != 2 {
		t.Fatalf("proposal records after second run = %d, want 2", len(proposals))
	}
	text := proposalText(proposals)
	if got := strings.Count(text, "first proposal"); got != 1 {
		t.Errorf("unchanged proposal appears %d times, want 1:\n%s", got, text)
	}
	if !strings.Contains(text, "second proposal") {
		t.Errorf("proposals file is missing the second proposal:\n%s", text)
	}
	if actions := f.actions(t, "proposal_shown"); len(actions) != 2 {
		t.Errorf("proposal_shown actions = %d, want 2", len(actions))
	}
}

func TestProposalRecordCarriesPageGroupAndRestrictedMode(t *testing.T) {
	f := newFixture(t)
	const pageGUID = "P20261205211544536786Q2b4IuIxu6ms"
	f.opc.setPages([]opc.Page{{
		ID: pageGUID, Index: 0, Text: "maybe buy milk", Date: "2026-12-05",
	}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t, taskItem("Buy milk", "maybe buy milk", 0.4, map[string]any{
			"group":  "Work",
			"reason": "the line is ambiguous",
			"due":    "2026-12-06",
		})), nil
	}
	p := f.pipeline(t, nil)

	if err := p.HandleFile(context.Background(), "file-1", "NOTE/DAILY.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	proposals := f.proposals(t)
	if len(proposals) != 1 {
		t.Fatalf("proposal records = %d, want 1", len(proposals))
	}
	record := proposals[0]
	if record.Timestamp != "2026-12-05T10:00:00+11:00" {
		t.Errorf("timestamp = %q, want the injected local time", record.Timestamp)
	}
	if record.NotebookPath != "/NOTE/DAILY.note" {
		t.Errorf("notebook path = %q, want /NOTE/DAILY.note", record.NotebookPath)
	}
	if record.Page != 1 || record.PageID != pageGUID {
		t.Errorf("page/page ID = %d/%q, want 1/%q", record.Page, record.PageID, pageGUID)
	}
	if record.Kind != "task" || record.Text != "Buy milk" || record.Quote != "maybe buy milk" {
		t.Errorf("proposal content = %+v", record)
	}
	if record.Group != "Work" || record.Confidence != 0.4 {
		t.Errorf("group/confidence = %q/%v, want Work/0.4", record.Group, record.Confidence)
	}
	if record.Due == nil {
		t.Error("due time is missing")
	}
	if record.HeldBack != "confidence 0.40 is below the 0.70 threshold" {
		t.Errorf("held back = %q, want the confidence reason", record.HeldBack)
	}
	if record.ModelReason != "the line is ambiguous" {
		t.Errorf("model reason = %q, want the extraction reason", record.ModelReason)
	}

	info, err := os.Stat(f.proposalsPath)
	if err != nil {
		t.Fatalf("stat proposals file: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("proposals file mode = %o, want 600", info.Mode().Perm())
	}
}

func TestItemIDsAreStableAndDistinguishPageAndKind(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{
		{ID: "p1", Index: 0, Text: "same line\npage one extra", Date: "2026-12-05"},
		{ID: "p2", Index: 1, Text: "same line\npage two extra", Date: "2026-12-05"},
	})
	f.llm.reply = func(_ int, user string) (string, error) {
		if strings.Contains(user, "page one") {
			return replyJSON(t,
				taskItem("Same task", "same line", 0.9, nil),
				eventItem("Same event", "same line", 0.9, map[string]any{
					"start": "2026-12-10", "all_day": true,
				}),
			), nil
		}
		return replyJSON(t, taskItem("Same task", "same line", 0.9, nil)), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()

	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("first HandleFile() error = %v", err)
	}
	idForKind := func(items []state.Item, kind string) string {
		t.Helper()
		for _, item := range items {
			if item.Kind == kind {
				return item.ID
			}
		}
		t.Fatalf("no %s item", kind)
		return ""
	}
	pageOne := f.items(t, "file-1", "p1")
	pageTwo := f.items(t, "file-1", "p2")
	taskOne := idForKind(pageOne, state.ItemKindTask)
	eventOne := idForKind(pageOne, state.ItemKindEvent)
	taskTwo := idForKind(pageTwo, state.ItemKindTask)
	if taskOne == eventOne {
		t.Errorf("task and event with the same quote share ID %q", taskOne)
	}
	if taskOne == taskTwo {
		t.Errorf("the same quote on two pages shares ID %q", taskOne)
	}

	f.opc.setPages([]opc.Page{
		{ID: "p1", Index: 0, Text: "same line\npage one changed", Date: "2026-12-05"},
		{ID: "p2", Index: 1, Text: "same line\npage two extra", Date: "2026-12-05"},
	})
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("second HandleFile() error = %v", err)
	}
	pageOne = f.items(t, "file-1", "p1")
	if got := idForKind(pageOne, state.ItemKindTask); got != taskOne {
		t.Errorf("task ID changed across runs: %q, want %q", got, taskOne)
	}
	if got := idForKind(pageOne, state.ItemKindEvent); got != eventOne {
		t.Errorf("event ID changed across runs: %q, want %q", got, eventOne)
	}
}

func TestDueTimeIsLocalEpochMilliseconds(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "call the dentist tomorrow at 3", Date: "2026-01-15",
	}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t, taskItem("Call the dentist", "call the dentist tomorrow at 3", 0.9, map[string]any{
			"detail": "Call ahead",
			"due":    "2026-01-15T15:00",
		})), nil
	}
	p := f.pipeline(t, nil)

	if err := p.HandleFile(context.Background(), "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	created := f.opc.createdTasks()
	if len(created) != 1 {
		t.Fatalf("created tasks = %d, want 1", len(created))
	}
	want := time.Date(2026, time.January, 15, 15, 0, 0, 0, f.loc).UnixMilli()
	if created[0].DueTime != want {
		t.Errorf("DueTime = %d, want %d (%s)", created[0].DueTime, want,
			time.Date(2026, time.January, 15, 15, 0, 0, 0, f.loc))
	}
	if utc := time.Date(2026, time.January, 15, 15, 0, 0, 0, time.UTC).UnixMilli(); created[0].DueTime == utc {
		t.Error("due time was interpreted as UTC, not Australia/Sydney")
	}
	if wantDetail := "Call ahead"; created[0].Detail != wantDetail {
		t.Errorf("task detail = %q, want %q", created[0].Detail, wantDetail)
	}
	if created[0].LinkedFileID != "file-1" {
		t.Errorf("linked file ID = %q, want file-1", created[0].LinkedFileID)
	}
	if created[0].LinkedPage != 1 {
		t.Errorf("linked page = %d, want 1", created[0].LinkedPage)
	}
}

func TestCreatedTaskCarriesFullPageLinkAndGroup(t *testing.T) {
	f := newFixture(t)
	f.opc.setGroups([]opc.TaskGroup{
		{ID: "g-work", Title: "Work"},
		{ID: "g-personal", Title: "Personal"},
	})
	const pageGUID = "P20261205211544536786Q2b4IuIxu6ms"
	f.opc.setPages([]opc.Page{{
		ID: pageGUID, Index: 0,
		Text: "call plumber\nbuy milk\nrenew passport\nwater plants", Date: "2026-12-05",
	}})
	var prompts []string
	f.llm.reply = func(_ int, user string) (string, error) {
		prompts = append(prompts, user)
		return replyJSON(t,
			taskItem("Call plumber", "call plumber", 0.95, map[string]any{"group": "work"}),
			taskItem("Buy milk", "buy milk", 0.95, map[string]any{"group": "Personal"}),
			taskItem("Renew passport", "renew passport", 0.95, map[string]any{"group": "Errands"}),
			taskItem("Water plants", "water plants", 0.95, nil),
		), nil
	}
	p := f.pipeline(t, nil)

	// The event path has no leading slash; OPC's list_files form does.
	if err := p.HandleFile(context.Background(), "file-1", "NOTE/DAILY.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	if got := f.opc.listCallCount(); got != 1 {
		t.Errorf("list_tasks calls = %d, want 1 for the whole run", got)
	}
	if len(prompts) != 1 {
		t.Fatalf("model calls = %d, want 1", len(prompts))
	}
	for _, want := range []string{
		"Notebook: DAILY.note",
		"Available task groups: Work, Personal",
	} {
		if !strings.Contains(prompts[0], want) {
			t.Errorf("extraction prompt does not contain %q:\n%s", want, prompts[0])
		}
	}

	created := f.opc.createdTasks()
	if len(created) != 4 {
		t.Fatalf("created tasks = %d, want 4", len(created))
	}
	wantGroups := []string{"g-work", "g-personal", "", ""}
	for i, task := range created {
		if task.LinkedFileID != "file-1" {
			t.Errorf("task %d linked file ID = %q, want file-1", i, task.LinkedFileID)
		}
		if task.LinkedFilePath != "/NOTE/DAILY.note" {
			t.Errorf("task %d linked file path = %q, want /NOTE/DAILY.note", i, task.LinkedFilePath)
		}
		if task.LinkedPageID != pageGUID {
			t.Errorf("task %d linked page ID = %q, want %q", i, task.LinkedPageID, pageGUID)
		}
		if task.LinkedPage != 1 {
			t.Errorf("task %d linked page = %d, want 1", i, task.LinkedPage)
		}
		if task.GroupID != wantGroups[i] {
			t.Errorf("task %d group ID = %q, want %q", i, task.GroupID, wantGroups[i])
		}
	}
}

func TestTaskUpdateBackfillsMissingLinkWithoutChangingGroup(t *testing.T) {
	f := newFixture(t)
	f.opc.setGroups([]opc.TaskGroup{
		{ID: "g-work", Title: "Work"},
		{ID: "g-personal", Title: "Personal"},
	})
	const pageGUID = "P20261205211544536786Q2b4IuIxu6ms"
	f.opc.setPages([]opc.Page{{
		ID: pageGUID, Index: 0, Text: "buy milk", Date: "2026-12-05",
	}})
	f.llm.reply = func(_ int, user string) (string, error) {
		if strings.Contains(user, "buy oat milk") {
			return replyJSON(t, taskItem("Buy oat milk", "buy oat milk", 0.95, map[string]any{
				"matches": f.itemForQuote(t, "file-1", pageGUID, "buy milk").ID,
				"group":   "Work",
			})), nil
		}
		return replyJSON(t, taskItem("Buy milk", "buy milk", 0.95, map[string]any{
			"group": "Work",
		})), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()

	if err := p.HandleFile(ctx, "file-1", "NOTE/DAILY.note"); err != nil {
		t.Fatalf("first HandleFile() error = %v", err)
	}
	first := f.itemForQuote(t, "file-1", pageGUID, "buy milk")
	if first.OPCTaskID == "" {
		t.Fatal("task was not written to OPC")
	}
	if !f.opc.mutateTask(first.OPCTaskID, func(task *opc.Task) {
		task.GroupID = "g-personal" // the owner moved it by hand
		task.LinkFileID = ""
		task.LinkFilePath = ""
		task.LinkPageID = ""
		task.LinkPage = 0
	}) {
		t.Fatalf("OPC task %q disappeared", first.OPCTaskID)
	}

	f.opc.setPages([]opc.Page{{
		ID: pageGUID, Index: 0, Text: "buy oat milk", Date: "2026-12-05",
	}})
	if err := p.HandleFile(ctx, "file-1", "NOTE/DAILY.note"); err != nil {
		t.Fatalf("second HandleFile() error = %v", err)
	}

	updates := f.opc.taskUpdates()
	if len(updates) != 1 {
		t.Fatalf("task updates = %d, want 1", len(updates))
	}
	update := updates[0]
	if update.LinkedFileID == nil || *update.LinkedFileID != "file-1" {
		t.Errorf("linked file ID update = %v, want file-1", update.LinkedFileID)
	}
	if update.LinkedFilePath == nil || *update.LinkedFilePath != "/NOTE/DAILY.note" {
		t.Errorf("linked file path update = %v, want /NOTE/DAILY.note", update.LinkedFilePath)
	}
	if update.LinkedPageID == nil || *update.LinkedPageID != pageGUID {
		t.Errorf("linked page ID update = %v, want %q", update.LinkedPageID, pageGUID)
	}
	if update.LinkedPageNumber == nil || *update.LinkedPageNumber != 1 {
		t.Errorf("linked page number update = %v, want 1", update.LinkedPageNumber)
	}

	task, ok := f.opc.taskByID(first.OPCTaskID)
	if !ok {
		t.Fatalf("OPC task %q disappeared", first.OPCTaskID)
	}
	if task.LinkFileID != "file-1" || task.LinkFilePath != "/NOTE/DAILY.note" ||
		task.LinkPageID != pageGUID || task.LinkPage != 1 {
		t.Errorf("task link after backfill = %+v, want full page link", task)
	}
	if task.GroupID != "g-personal" {
		t.Errorf("task group after update = %q, want the owner's g-personal", task.GroupID)
	}
}

func TestAllDayEventWithoutEndUsesTheSameDay(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "team meeting", Date: "2026-01-15",
	}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t, eventItem("Team meeting", "team meeting", 0.9, map[string]any{
			"start": "2026-01-20", "all_day": true,
		})), nil
	}
	p := f.pipeline(t, nil)

	if err := p.HandleFile(context.Background(), "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	if puts := f.cal.putCount(); puts != 1 {
		t.Fatalf("calendar writes = %d, want 1", puts)
	}
	event := f.cal.lastPut().Event
	if !event.AllDay {
		t.Error("event is not all-day")
	}
	wantStart := time.Date(2026, time.January, 20, 0, 0, 0, 0, f.loc)
	if !event.Start.Equal(wantStart) {
		t.Errorf("event start = %s, want %s", event.Start, wantStart)
	}
	if !event.End.Equal(event.Start) {
		t.Errorf("event end = %s, want the same day as start %s", event.End, event.Start)
	}
	item := f.itemForQuote(t, "file-1", "p1", "team meeting")
	if item.CalDAVUID != event.UID {
		t.Errorf("item CalDAV UID = %q, want %q", item.CalDAVUID, event.UID)
	}
	if !strings.HasPrefix(event.UID, "supernote-") || !strings.HasSuffix(event.UID, "@supernote") {
		t.Errorf("event UID = %q, want a stable supernote UID", event.UID)
	}
}

func TestDuplicateExtractionsWriteOnce(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "buy milk", Date: "2026-12-05",
	}})
	f.llm.reply = func(int, string) (string, error) {
		item := taskItem("Buy milk", "buy milk", 0.95, nil)
		return replyJSON(t, item, item), nil
	}
	p := f.pipeline(t, nil)

	if err := p.HandleFile(context.Background(), "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	if created := f.opc.createdTasks(); len(created) != 1 {
		t.Errorf("created tasks = %d, want 1 for a duplicated extraction", len(created))
	}
	if rows := f.items(t, "file-1", "p1"); len(rows) != 1 {
		t.Errorf("item rows = %d, want 1", len(rows))
	}
}

func TestRewordedEventUpdatesTheSameCalDAVObject(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "team meeting", Date: "2026-12-05",
	}})
	f.llm.reply = func(_ int, user string) (string, error) {
		if strings.Contains(user, "team meeting moved") {
			return replyJSON(t, eventItem("Team meeting moved", "team meeting moved", 0.9, map[string]any{
				"start":   "2026-12-10",
				"all_day": true,
				"matches": f.itemForQuote(t, "file-1", "p1", "team meeting").ID,
			})), nil
		}
		return replyJSON(t, eventItem("Team meeting", "team meeting", 0.9, map[string]any{
			"start": "2026-12-10", "all_day": true,
		})), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()

	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("first HandleFile() error = %v", err)
	}
	item := f.itemForQuote(t, "file-1", "p1", "team meeting")
	uid := "supernote-" + item.ID + "@supernote"
	firstMap, err := f.store.EventMapByItem(ctx, item.ID)
	if err != nil {
		t.Fatalf("read event map: %v", err)
	}

	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "team meeting moved", Date: "2026-12-05",
	}})
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("second HandleFile() error = %v", err)
	}

	if puts := f.cal.putCount(); puts != 2 {
		t.Fatalf("calendar writes = %d, want 2", puts)
	}
	if got := f.cal.lastPut().IfMatch; got != firstMap.ETag {
		t.Errorf("update ifMatch = %q, want %q", got, firstMap.ETag)
	}
	f.cal.mu.Lock()
	eventCount := len(f.cal.events)
	f.cal.mu.Unlock()
	if eventCount != 1 {
		t.Errorf("calendar objects = %d, want 1", eventCount)
	}
	event, ok := f.cal.event(uid)
	if !ok {
		t.Fatalf("calendar event %q disappeared", uid)
	}
	if event.Summary != "Team meeting moved" {
		t.Errorf("event summary = %q, want Team meeting moved", event.Summary)
	}
	secondMap, err := f.store.EventMapByItem(ctx, item.ID)
	if err != nil {
		t.Fatalf("read updated event map: %v", err)
	}
	if secondMap.ETag == firstMap.ETag {
		t.Errorf("event map etag did not advance: %q", secondMap.ETag)
	}
}

func TestUnchangedTaskIsNotRewritten(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "buy milk", Date: "2026-12-05",
	}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t, taskItem("Buy milk", "buy milk", 0.95, nil)), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()

	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("first HandleFile() error = %v", err)
	}
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "buy milk\nan unrelated note", Date: "2026-12-05",
	}})
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("second HandleFile() error = %v", err)
	}

	if created := f.opc.createdTasks(); len(created) != 1 {
		t.Errorf("created tasks = %d, want 1", len(created))
	}
	if updates := f.opc.taskUpdates(); len(updates) != 0 {
		t.Errorf("task updates = %d, want 0 when every field already matches", len(updates))
	}
}

func TestOlderItemsAreLeftUntouched(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "keep this\ndrop this", Date: "2026-12-05",
	}})
	f.llm.reply = func(_ int, user string) (string, error) {
		if strings.Contains(user, "only this") {
			return replyJSON(t, taskItem("Only this", "only this", 0.95, nil)), nil
		}
		return replyJSON(t,
			taskItem("Keep this", "keep this", 0.95, nil),
			taskItem("Drop this", "drop this", 0.95, nil),
		), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()

	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("first HandleFile() error = %v", err)
	}
	if rows := f.items(t, "file-1", "p1"); len(rows) != 2 {
		t.Fatalf("item rows after first run = %d, want 2", len(rows))
	}
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "only this", Date: "2026-12-05",
	}})
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("second HandleFile() error = %v", err)
	}

	rows := f.items(t, "file-1", "p1")
	if len(rows) != 3 {
		t.Fatalf("item rows after the model omitted older items = %d, want 3", len(rows))
	}
	for _, quote := range []string{"keep this", "drop this"} {
		item := f.itemForQuote(t, "file-1", "p1", quote)
		if item.Status != state.ItemStatusWritten {
			t.Errorf("older item %q status = %q, want written", quote, item.Status)
		}
	}
}

func TestEventWithoutCalendarIsProposed(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "team meeting", Date: "2026-12-05",
	}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t, eventItem("Team meeting", "team meeting", 0.9, map[string]any{
			"start": "2026-12-10", "all_day": true,
		})), nil
	}
	p := f.pipeline(t, func(opts *Options) { opts.Calendar = nil })

	if err := p.HandleFile(context.Background(), "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	if puts := f.cal.putCount(); puts != 0 {
		t.Errorf("calendar writes = %d, want 0 when the calendar is missing", puts)
	}
	item := f.itemForQuote(t, "file-1", "p1", "team meeting")
	if item.Status != state.ItemStatusProposed {
		t.Errorf("item status = %q, want proposed", item.Status)
	}
	proposals := f.proposals(t)
	if len(proposals) != 1 || proposals[0].Text != "Team meeting" {
		t.Errorf("proposals = %+v, want one Team meeting record", proposals)
	}
}

func TestRejectedItemIsRecordedWithoutPageText(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "hello world", Date: "2026-12-05",
	}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t, taskItem("Invented task", "missing line", 0.9, nil)), nil
	}
	p := f.pipeline(t, nil)

	if err := p.HandleFile(context.Background(), "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	if rows := f.items(t, "file-1", "p1"); len(rows) != 0 {
		t.Errorf("item rows = %d, want 0 for a rejected item", len(rows))
	}
	if _, ok := f.pageHash(t, "file-1", "p1"); !ok {
		t.Error("page hash was not set after a successful page with a rejected item")
	}
	actions := f.actions(t, "rejected")
	if len(actions) != 1 {
		t.Fatalf("rejected actions = %d, want 1", len(actions))
	}
	if strings.Contains(f.logs.String(), "hello world") {
		t.Errorf("log contains page text:\n%s", f.logs.String())
	}
}

func TestEachItemOutcomeIsLoggedAndHeldBackItemsExplainWhy(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "secret errand one\nsecret errand two", Date: "2026-12-05",
	}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t,
			taskItem("Errand one", "secret errand one", 0.9, nil),
			taskItem("Errand two", "secret errand two", 0.6, map[string]any{"reason": "unclear whether this is intended"}),
		), nil
	}
	p := f.pipeline(t, nil)

	if err := p.HandleFile(context.Background(), "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}

	logs := f.logs.String()
	for _, want := range []string{
		"page extracted", "items=2", "rejected=0",
		"outcome=synced", "confidence=0.9",
		"outcome=proposed", "confidence=0.6", "confidence 0.60 is below the 0.70 threshold",
	} {
		if !strings.Contains(logs, want) {
			t.Errorf("logs are missing %q:\n%s", want, logs)
		}
	}
	if strings.Contains(logs, "secret errand") {
		t.Errorf("info logs contain page text:\n%s", logs)
	}

	proposals := f.proposals(t)
	if len(proposals) != 1 {
		t.Fatalf("proposal records = %d, want only the held-back item", len(proposals))
	}
	if proposals[0].HeldBack != "confidence 0.60 is below the 0.70 threshold" {
		t.Errorf("held back = %q, want the confidence reason", proposals[0].HeldBack)
	}
	if proposals[0].ModelReason != "unclear whether this is intended" {
		t.Errorf("model reason = %q, want the extraction reason", proposals[0].ModelReason)
	}
	if proposals[0].Text == "Errand one" {
		t.Error("proposals file contains the item that was written")
	}
}

func TestItemWithoutModelDetailHasNoNotes(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "- Go to Aldi tomorrow\n- Dinner with Mum Saturday 6pm", Date: "2026-12-05",
	}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t,
			taskItem("Go to Aldi", "- Go to Aldi tomorrow", 0.9, map[string]any{"due": "2026-12-06"}),
			eventItem("Dinner with Mum", "- Dinner with Mum Saturday 6pm", 0.9, map[string]any{
				"start": "2026-12-12T18:00",
			}),
		), nil
	}
	p := f.pipeline(t, nil)

	if err := p.HandleFile(context.Background(), "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	created := f.opc.createdTasks()
	if len(created) != 1 || created[0].Detail != "" {
		t.Errorf("created tasks = %+v, want one task with no detail", created)
	}
	if f.cal.putCount() != 1 || f.cal.lastPut().Event.Description != "" {
		t.Errorf("calendar puts = %d, last = %+v, want one event with no description",
			f.cal.putCount(), f.cal.lastPut().Event)
	}
	if row := f.itemForQuote(t, "file-1", "p1", "- Go to Aldi tomorrow"); row.Quote == "" {
		t.Error("the quote is no longer stored with the item")
	}
}

func TestRereadHandwritingIsNotProcessedAgainButARealEditIs(t *testing.T) {
	f := newFixture(t)
	original := "- call vet thursday 2pm\n- recent claims review"
	f.opc.setPages([]opc.Page{{ID: "p1", Index: 0, Text: original, Date: "2026-12-05"}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t, taskItem("Call vet", "call vet thursday 2pm", 0.9, nil)), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	firstHash, _ := f.pageHash(t, "file-1", "p1")

	// The device syncs again and OPC reads the same handwriting differently.
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "call vet thursday 2pm\nrecentclaims review", Date: "2026-12-05",
	}})
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() after re-read error = %v", err)
	}
	if got := f.llm.callCount(); got != 1 {
		t.Errorf("model calls after a re-read = %d, want 1", got)
	}
	if hash, _ := f.pageHash(t, "file-1", "p1"); hash != firstHash {
		t.Errorf("page hash changed on a re-read: %q, want %q", hash, firstHash)
	}

	// A change of day is a real edit, even though it is a single word.
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "call vet friday 2pm\nrecentclaims review", Date: "2026-12-05",
	}})
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() after edit error = %v", err)
	}
	if got := f.llm.callCount(); got != 2 {
		t.Errorf("model calls after a real edit = %d, want 2", got)
	}
}

func TestPageTextIsStoredForRowsThatPredateIt(t *testing.T) {
	f := newFixture(t)
	text := "call vet thursday 2pm"
	f.opc.setPages([]opc.Page{{ID: "p1", Index: 0, Text: text, Date: "2026-12-05"}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t, taskItem("Call vet", "call vet thursday", 0.9, nil)), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()
	// A row from before page text was stored: a hash and no text.
	if err := f.store.SetPageHash(ctx, "file-1", "p1", textHash(text)); err != nil {
		t.Fatal(err)
	}

	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	if stored, err := f.store.PageText(ctx, "file-1", "p1"); err != nil || stored != text {
		t.Fatalf("stored text = %q, %v, want the page text filled in", stored, err)
	}

	f.opc.setPages([]opc.Page{{ID: "p1", Index: 0, Text: "call vet thursday 2 pm", Date: "2026-12-05"}})
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() after re-read error = %v", err)
	}
	if got := f.llm.callCount(); got != 0 {
		t.Errorf("model calls = %d, want 0: the filled-in text should let a re-read be recognised", got)
	}
}

func TestChangedPageWithNoStoredTextIsProcessed(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{ID: "p1", Index: 0, Text: "call vet thursday", Date: "2026-12-05"}})
	f.llm.reply = func(int, string) (string, error) {
		return replyJSON(t, taskItem("Call vet", "call vet thursday", 0.9, nil)), nil
	}
	p := f.pipeline(t, nil)
	if err := f.store.SetPageHash(context.Background(), "file-1", "p1", "hash-of-older-text"); err != nil {
		t.Fatal(err)
	}

	if err := p.HandleFile(context.Background(), "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	if got := f.llm.callCount(); got != 1 {
		t.Errorf("model calls = %d, want 1: with nothing to compare against, a different hash is a change", got)
	}
}

func TestRelativeDatesResolveFromTodayNotThePageDate(t *testing.T) {
	f := newFixture(t) // today is Saturday 2026-12-05
	f.opc.setPages([]opc.Page{{
		ID: "p1", Index: 0, Text: "go to aldi tomorrow", Date: "2026-12-04",
	}})
	var prompt string
	f.llm.reply = func(_ int, user string) (string, error) {
		prompt = user
		return replyJSON(t, taskItem("Go to Aldi", "go to aldi tomorrow", 0.9, map[string]any{"due": "2026-12-06"})), nil
	}
	p := f.pipeline(t, nil)

	if err := p.HandleFile(context.Background(), "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("HandleFile() error = %v", err)
	}
	if !strings.Contains(prompt, "Today: Saturday 2026-12-05") {
		t.Errorf("prompt does not state today's date:\n%s", prompt)
	}
	if strings.Contains(prompt, "2026-12-04") || strings.Contains(prompt, "Friday") {
		t.Errorf("prompt still carries the page date:\n%s", prompt)
	}
}

func TestWrittenLineIsNotRewrittenWhenReadAgainOnALaterDay(t *testing.T) {
	f := newFixture(t)
	f.opc.setPages([]opc.Page{{ID: "p1", Index: 0, Text: "go to aldi tomorrow", Date: "2026-12-04"}})
	f.llm.reply = func(_ int, user string) (string, error) {
		// The model resolves "tomorrow" from the Today line it is given.
		due := "2026-12-06"
		if strings.Contains(user, "Today: Monday 2026-12-07") {
			due = "2026-12-08"
		}
		return replyJSON(t, taskItem("Go to Aldi", "go to aldi tomorrow", 0.9, map[string]any{"due": due})), nil
	}
	p := f.pipeline(t, nil)
	ctx := context.Background()
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("first HandleFile() error = %v", err)
	}
	wantDue := time.Date(2026, time.December, 6, 0, 0, 0, 0, f.loc).UnixMilli()
	if created := f.opc.createdTasks(); len(created) != 1 || created[0].DueTime != wantDue {
		t.Fatalf("created tasks = %+v, want one due 2026-12-06", created)
	}

	// Two days later a new line is added; the old line is read again.
	f.now = f.now.Add(48 * time.Hour)
	f.opc.setPages([]opc.Page{{ID: "p1", Index: 0, Text: "go to aldi tomorrow\nbook dentist", Date: "2026-12-04"}})
	if err := p.HandleFile(ctx, "file-1", "/NOTE/Book.note"); err != nil {
		t.Fatalf("second HandleFile() error = %v", err)
	}
	if updates := f.opc.taskUpdates(); len(updates) != 0 {
		t.Errorf("task updates = %+v, want none: the old line must keep its date", updates)
	}
	if got := len(f.opc.createdTasks()); got != 1 {
		t.Errorf("created tasks = %d, want 1", got)
	}
}
