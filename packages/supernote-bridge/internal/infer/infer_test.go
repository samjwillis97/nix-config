package infer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
	_ "time/tzdata"
)

type fakeCompleter struct {
	replies []string
	errs    []error

	calls   int
	systems []string
	users   []string
	schemas []json.RawMessage
	names   []string
}

func (f *fakeCompleter) Complete(_ context.Context, system, user string, schema json.RawMessage, schemaName string) (string, error) {
	f.calls++
	f.systems = append(f.systems, system)
	f.users = append(f.users, user)
	f.schemas = append(f.schemas, schema)
	f.names = append(f.names, schemaName)

	index := f.calls - 1
	if index < len(f.errs) && f.errs[index] != nil {
		return "", f.errs[index]
	}
	if index < len(f.replies) {
		return f.replies[index], nil
	}
	return "", fmt.Errorf("unexpected Complete call %d", f.calls)
}

func sydney(t *testing.T) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation("Australia/Sydney")
	if err != nil {
		t.Fatalf("load Australia/Sydney: %v", err)
	}
	return loc
}

func testRequest(t *testing.T, pageText string) Request {
	t.Helper()
	return Request{
		PageText: pageText,
		Today:    time.Date(2026, time.December, 6, 0, 0, 0, 0, time.UTC),
		Loc:      sydney(t),
	}
}

func itemsReply(items ...map[string]any) string {
	raw := make([]any, len(items))
	for i, item := range items {
		raw[i] = item
	}
	data, err := json.Marshal(map[string]any{"items": raw})
	if err != nil {
		panic(err)
	}
	return string(data)
}

func taskFields(text, quote string, confidence any) map[string]any {
	return map[string]any{
		"kind":       "task",
		"text":       text,
		"quote":      quote,
		"confidence": confidence,
	}
}

func mustExtract(t *testing.T, fake *fakeCompleter, req Request) Result {
	t.Helper()
	result, err := Extract(context.Background(), fake, req)
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	return result
}

func TestExtractPrompt(t *testing.T) {
	pageText := "- how should the team document this?\n  we could discuss later\n- buy bird seed"
	req := testRequest(t, pageText)
	req.Existing = []Existing{
		{ID: "task-1", Kind: "task", Text: "buy filter"},
		{ID: "event-2", Kind: "event", Text: "call vet"},
	}
	req.Notebook = "DAILY.note"
	req.Groups = []string{"Work", "Server", "Personal"}
	fake := &fakeCompleter{replies: []string{`{"items":[]}`}}

	result := mustExtract(t, fake, req)
	if fake.calls != 1 {
		t.Fatalf("Complete calls = %d, want 1", fake.calls)
	}
	if len(result.Items) != 0 || len(result.Rejected) != 0 {
		t.Fatalf("result = %+v, want empty", result)
	}

	user := fake.users[0]
	for _, want := range []string{
		"Sunday 2026-12-06",
		"Australia/Sydney",
		"Notebook: DAILY.note",
		"Available task groups: Work, Server, Personal",
		"task-1",
		"event-2",
		pageText,
	} {
		if !strings.Contains(user, want) {
			t.Errorf("user prompt does not contain %q:\n%s", want, user)
		}
	}

	system := fake.systems[0]
	for _, want := range []string{
		"intends to do or attend",
		"Questions to ask someone",
		"ideas, notes and reflections",
		"Read the whole page before deciding",
		"running work log",
		"ideas, brainstorm, or next-ideas heading",
		"question addressed to a named person",
		"Question for <name>",
		"The page date is not an event date",
		"Do not lower confidence solely because an item is terse",
		"exact source line",
		"next occurrence",
		"24-hour local time",
		"Omit",
		"genuinely uncertain",
		"0.85 to 0.95",
		"Low confidence does not turn a non-item into an item",
		"group is a task group title",
		"mixes work and personal notes",
		"Events use null",
		`{"items": []}`,
		"Never invent items",
		"only JSON matching",
	} {
		if !strings.Contains(system, want) {
			t.Errorf("system prompt does not contain %q", want)
		}
	}

	if fake.names[0] != SchemaName {
		t.Errorf("schema name = %q, want %q", fake.names[0], SchemaName)
	}
	if !json.Valid(fake.schemas[0]) {
		t.Errorf("schema is not valid JSON: %s", fake.schemas[0])
	}
}

func TestExtractPromptCarriesSyntheticPageContext(t *testing.T) {
	pageText := `The printer queue fix is in progress.
- needs testing after deploy
NEXT IDEAS
- auto-tag notes
- link exports
buy bird seed
Dentist with Alex Tuesday 4pm
Question for Alex: why this design?`
	req := testRequest(t, pageText)
	req.Notebook = "DAILY.note"
	req.Groups = []string{"Work", "Personal"}
	fake := &fakeCompleter{replies: []string{`{"items":[]}`}}

	mustExtract(t, fake, req)
	user := fake.users[0]
	for _, want := range []string{
		"Notebook: DAILY.note",
		"Available task groups: Work, Personal",
		"needs testing after deploy",
		"NEXT IDEAS",
		"buy bird seed",
		"Dentist with Alex Tuesday 4pm",
		"Question for Alex: why this design?",
	} {
		if !strings.Contains(user, want) {
			t.Errorf("user prompt does not contain %q:\n%s", want, user)
		}
	}
}

func TestSchemaRequiresNullableGroup(t *testing.T) {
	var schema struct {
		Properties struct {
			Items struct {
				Items struct {
					Properties map[string]json.RawMessage `json:"properties"`
					Required   []string                   `json:"required"`
				} `json:"items"`
			} `json:"items"`
		} `json:"properties"`
	}
	if err := json.Unmarshal(Schema(), &schema); err != nil {
		t.Fatalf("unmarshal schema: %v", err)
	}
	raw, ok := schema.Properties.Items.Items.Properties["group"]
	if !ok {
		t.Fatal("schema has no group property")
	}
	var property struct {
		Type []string `json:"type"`
	}
	if err := json.Unmarshal(raw, &property); err != nil {
		t.Fatalf("unmarshal group property: %v", err)
	}
	types := strings.Join(property.Type, ",")
	if !strings.Contains(types, "string") || !strings.Contains(types, "null") {
		t.Errorf("group type = %v, want nullable string", property.Type)
	}
	required := false
	for _, name := range schema.Properties.Items.Items.Required {
		if name == "group" {
			required = true
			break
		}
	}
	if !required {
		t.Error("group is not a required schema property")
	}
}

func TestExtractUsesTodaysDatePart(t *testing.T) {
	req := testRequest(t, "a note")
	// In Sydney this instant is Monday, but Today's date part is Sunday.
	req.Today = time.Date(2026, time.December, 6, 23, 30, 0, 0, time.UTC)
	fake := &fakeCompleter{replies: []string{`{"items":[]}`}}

	mustExtract(t, fake, req)
	user := fake.users[0]
	if !strings.Contains(user, "Sunday 2026-12-06") {
		t.Errorf("user prompt does not use Today's date part:\n%s", user)
	}
	if strings.Contains(user, "Monday 2026-12-07") {
		t.Errorf("user prompt converted Today to the timezone:\n%s", user)
	}
}

func TestExtractTolerantParsing(t *testing.T) {
	tests := []struct {
		name           string
		pageText       string
		reply          string
		wantConfidence float64
		wantQuote      string
	}{
		{
			name:           "fenced JSON with surrounding prose",
			reply:          "Here is the result:\n```json\n" + itemsReply(taskFields("Buy filter", "buy wet dry vac air filter", 0.9)) + "\n```\nDone.",
			wantConfidence: 0.9,
			wantQuote:      "buy wet dry vac air filter",
		},
		{
			name:           "JSON inside prose",
			reply:          "Sure! " + itemsReply(taskFields("Buy filter", "buy wet dry vac air filter", 0.8)) + " Hope that helps.",
			wantConfidence: 0.8,
			wantQuote:      "buy wet dry vac air filter",
		},
		{
			name:           "confidence as a string",
			reply:          itemsReply(taskFields("Buy filter", "buy wet dry vac air filter", "0.7")),
			wantConfidence: 0.7,
			wantQuote:      "buy wet dry vac air filter",
		},
		{
			name:           "unclosed code fence",
			reply:          "```json\n" + itemsReply(taskFields("Buy filter", "buy wet dry vac air filter", 0.65)),
			wantConfidence: 0.65,
			wantQuote:      "buy wet dry vac air filter",
		},
		{
			name:           "unbalanced brace inside a quoted string",
			pageText:       "write {config docs",
			reply:          `{"items":[{"kind":"task","text":"Write config docs","quote":"write {config docs","confidence":0.6}]}`,
			wantConfidence: 0.6,
			wantQuote:      "write {config docs",
		},
		{
			name:           "escaped quotes inside a quoted string",
			pageText:       `say "hi" to Sam`,
			reply:          `{"items":[{"kind":"task","text":"Say hi","quote":"say \"hi\" to Sam","confidence":0.5}]}`,
			wantConfidence: 0.5,
			wantQuote:      `say "hi" to Sam`,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			pageText := tt.pageText
			if pageText == "" {
				pageText = "buy wet dry vac air filter"
			}
			req := testRequest(t, pageText)
			fake := &fakeCompleter{replies: []string{tt.reply}}

			result := mustExtract(t, fake, req)
			if len(result.Items) != 1 {
				t.Fatalf("items = %d, rejected = %+v, want 1 item", len(result.Items), result.Rejected)
			}
			item := result.Items[0]
			if item.Confidence != tt.wantConfidence {
				t.Errorf("confidence = %v, want %v", item.Confidence, tt.wantConfidence)
			}
			if item.Quote != tt.wantQuote {
				t.Errorf("quote = %q, want %q", item.Quote, tt.wantQuote)
			}
		})
	}
}

func TestExtractRetriesOnceWithProblem(t *testing.T) {
	req := testRequest(t, "buy wet dry vac air filter")
	valid := itemsReply(taskFields("Buy filter", "buy wet dry vac air filter", 0.9))
	fake := &fakeCompleter{replies: []string{"this is not JSON", valid}}

	result := mustExtract(t, fake, req)
	if fake.calls != 2 {
		t.Fatalf("Complete calls = %d, want 2", fake.calls)
	}
	if len(result.Items) != 1 {
		t.Fatalf("items = %d, want 1", len(result.Items))
	}

	first, second := fake.users[0], fake.users[1]
	if !strings.HasPrefix(second, first) {
		t.Errorf("retry prompt does not start with the original prompt:\nfirst:\n%s\nsecond:\n%s", first, second)
	}
	if second == first {
		t.Error("retry prompt is identical to the original prompt")
	}
	if !strings.Contains(second, "previous reply") {
		t.Errorf("retry prompt does not describe the previous problem:\n%s", second)
	}
	if !strings.Contains(second, "JSON object") {
		t.Errorf("retry prompt does not mention the expected JSON:\n%s", second)
	}
	if fake.systems[0] != fake.systems[1] {
		t.Error("retry used a different system prompt")
	}
	if string(fake.schemas[0]) != string(fake.schemas[1]) {
		t.Error("retry used a different schema")
	}
	if fake.names[0] != fake.names[1] {
		t.Error("retry used a different schema name")
	}
}

func TestExtractRetriesOnUnusableReply(t *testing.T) {
	valid := itemsReply(taskFields("Buy filter", "buy wet dry vac air filter", 0.9))
	tests := []struct {
		name  string
		reply string
	}{
		{name: "prose only", reply: "no json here"},
		{name: "missing items", reply: `{"unexpected": true}`},
		{name: "null items", reply: `{"items": null}`},
		{name: "items not an array", reply: `{"items": "nope"}`},
		{name: "unbalanced JSON", reply: `{"items": [}`},
		{name: "fenced non-JSON", reply: "```json\nnot json\n```"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := testRequest(t, "buy wet dry vac air filter")
			fake := &fakeCompleter{replies: []string{tt.reply, valid}}
			result := mustExtract(t, fake, req)
			if fake.calls != 2 {
				t.Fatalf("Complete calls = %d, want 2", fake.calls)
			}
			if len(result.Items) != 1 {
				t.Fatalf("items = %d, want 1", len(result.Items))
			}
		})
	}
}

func TestExtractSecondFailureDoesNotLeakPageText(t *testing.T) {
	const secret = "SECRET HANDWRITING about Charlie"
	tests := []struct {
		name  string
		reply string
	}{
		{name: "plain text", reply: "not JSON: " + secret},
		{name: "inside a JSON string", reply: `{"items": "` + secret + `"}`},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := testRequest(t, secret)
			fake := &fakeCompleter{replies: []string{"not JSON", tt.reply}}
			_, err := Extract(context.Background(), fake, req)
			if err == nil {
				t.Fatal("Extract returned nil error")
			}
			if fake.calls != 2 {
				t.Errorf("Complete calls = %d, want 2", fake.calls)
			}
			if strings.Contains(err.Error(), secret) {
				t.Errorf("error leaks page text: %v", err)
			}
		})
	}
}

func TestExtractMatchesExistingItems(t *testing.T) {
	req := testRequest(t, "buy wet dry vac air filter\nCall vet about Charlie Thursday 2pm")
	req.Existing = []Existing{
		{ID: "task-1", Kind: "task", Text: "buy filter"},
		{ID: "event-2", Kind: "event", Text: "call vet"},
	}
	fake := &fakeCompleter{replies: []string{itemsReply(
		map[string]any{
			"kind": "task", "text": "Buy filter", "quote": "buy wet dry vac air filter",
			"confidence": 0.9, "matches": "missing-id",
		},
		map[string]any{
			"kind": "event", "text": "Call vet", "quote": "Call vet about Charlie Thursday 2pm",
			"confidence": 0.8, "start": "2026-12-10T14:00", "matches": "event-2",
		},
	)}}

	result := mustExtract(t, fake, req)
	if len(result.Items) != 2 {
		t.Fatalf("items = %d, want 2", len(result.Items))
	}
	if len(result.Rejected) != 0 {
		t.Fatalf("rejected = %+v, want none", result.Rejected)
	}
	if result.Items[0].Text != "Buy filter" || result.Items[1].Text != "Call vet" {
		t.Errorf("model order not preserved: %q, %q", result.Items[0].Text, result.Items[1].Text)
	}
	if result.Items[0].Matches != "" {
		t.Errorf("unknown matches = %q, want cleared", result.Items[0].Matches)
	}
	if result.Items[1].Matches != "event-2" {
		t.Errorf("known matches = %q, want event-2", result.Items[1].Matches)
	}
}

func TestExtractRejectsNonObjectItem(t *testing.T) {
	req := testRequest(t, "buy wet dry vac air filter")
	valid := `{"kind":"task","text":"Buy filter","quote":"buy wet dry vac air filter","confidence":0.9}`
	fake := &fakeCompleter{replies: []string{`{"items":[42,` + valid + `]}`}}

	result := mustExtract(t, fake, req)
	if len(result.Items) != 1 {
		t.Fatalf("items = %d, want 1", len(result.Items))
	}
	if len(result.Rejected) != 1 {
		t.Fatalf("rejected = %d, want 1", len(result.Rejected))
	}
	if !strings.Contains(result.Rejected[0].Reason, "JSON object") {
		t.Errorf("reason = %q, want mention of JSON object", result.Rejected[0].Reason)
	}
	if string(result.Rejected[0].Raw) != "42" {
		t.Errorf("raw = %s, want 42", result.Rejected[0].Raw)
	}
}

func TestExtractPreservesRejectedOrder(t *testing.T) {
	req := testRequest(t, "buy wet dry vac air filter\nAnnual review")
	fake := &fakeCompleter{replies: []string{`{"items":[
		{"kind":"task","text":"","quote":"buy wet dry vac air filter","confidence":0.9},
		{"kind":"event","text":"Annual review","quote":"Annual review","confidence":0.9}
	]}`}}

	result := mustExtract(t, fake, req)
	if len(result.Rejected) != 2 {
		t.Fatalf("rejected = %d, want 2", len(result.Rejected))
	}
	if !strings.Contains(result.Rejected[0].Reason, "text") {
		t.Errorf("first reason = %q, want the empty-text rejection", result.Rejected[0].Reason)
	}
	if !strings.Contains(result.Rejected[1].Reason, "start") {
		t.Errorf("second reason = %q, want the missing-start rejection", result.Rejected[1].Reason)
	}
}

func TestExtractCompleterError(t *testing.T) {
	req := testRequest(t, "buy wet dry vac air filter")
	fake := &fakeCompleter{errs: []error{errors.New("model unavailable")}}

	_, err := Extract(context.Background(), fake, req)
	if err == nil {
		t.Fatal("Extract returned nil error")
	}
	if !strings.Contains(err.Error(), "model unavailable") {
		t.Errorf("error = %v, want the completer error", err)
	}
	if fake.calls != 1 {
		t.Errorf("Complete calls = %d, want 1 (no retry)", fake.calls)
	}
}

func TestExtractRequiresLocation(t *testing.T) {
	req := testRequest(t, "buy wet dry vac air filter")
	req.Loc = nil
	fake := &fakeCompleter{replies: []string{`{"items":[]}`}}

	_, err := Extract(context.Background(), fake, req)
	if err == nil {
		t.Fatal("Extract returned nil error")
	}
	if fake.calls != 0 {
		t.Errorf("Complete calls = %d, want 0", fake.calls)
	}
}

func TestExtractParsesTimesInSydneyAroundDST(t *testing.T) {
	req := testRequest(t, "setup day\nTeam offsite")
	req.Today = time.Date(2026, time.October, 3, 0, 0, 0, 0, time.UTC)
	fake := &fakeCompleter{replies: []string{itemsReply(
		map[string]any{
			"kind": "event", "text": "Setup day", "quote": "setup day",
			"confidence": 0.9, "start": "2026-10-02T10:00",
		},
		map[string]any{
			"kind": "event", "text": "Team offsite", "quote": "Team offsite",
			"confidence": 0.9, "start": "2026-10-05T10:00",
		},
	)}}

	result := mustExtract(t, fake, req)
	if len(result.Items) != 2 {
		t.Fatalf("items = %d, rejected = %+v, want 2", len(result.Items), result.Rejected)
	}

	before := result.Items[0].Start
	after := result.Items[1].Start
	if got := before.Format("-07:00"); got != "+10:00" {
		t.Errorf("before DST offset = %s, want +10:00", got)
	}
	if got := after.Format("-07:00"); got != "+11:00" {
		t.Errorf("after DST offset = %s, want +11:00", got)
	}
	if got := after.UTC().Format("2006-01-02T15:04"); got != "2026-10-04T23:00" {
		t.Errorf("after DST UTC = %s, want 2026-10-04T23:00", got)
	}
	if before.Hour() != 10 || after.Hour() != 10 {
		t.Errorf("local hours = %d and %d, want 10 and 10", before.Hour(), after.Hour())
	}
	if before.Location().String() != "Australia/Sydney" {
		t.Errorf("location = %s, want Australia/Sydney", before.Location())
	}
}

func TestSchema(t *testing.T) {
	if SchemaName != "page_items" {
		t.Errorf("SchemaName = %q, want page_items", SchemaName)
	}
	data := Schema()
	if !json.Valid(data) {
		t.Fatalf("schema is not valid JSON: %s", data)
	}

	var schema map[string]any
	if err := json.Unmarshal(data, &schema); err != nil {
		t.Fatalf("unmarshal schema: %v", err)
	}
	if schema["type"] != "object" {
		t.Errorf("schema type = %v, want object", schema["type"])
	}
	if schema["additionalProperties"] != false {
		t.Errorf("schema additionalProperties = %v, want false", schema["additionalProperties"])
	}
	topRequired := stringSet(t, schema["required"])
	if !topRequired["items"] {
		t.Error("schema does not require items")
	}

	properties := objectField(t, schema, "properties")
	items := objectField(t, properties, "items")
	if items["type"] != "array" {
		t.Errorf("items type = %v, want array", items["type"])
	}
	item := objectField(t, items, "items")
	if item["type"] != "object" {
		t.Errorf("item type = %v, want object", item["type"])
	}
	if item["additionalProperties"] != false {
		t.Errorf("item additionalProperties = %v, want false", item["additionalProperties"])
	}

	itemProperties := objectField(t, item, "properties")
	itemRequired := stringSet(t, item["required"])
	if len(itemRequired) != len(itemProperties) {
		t.Errorf("required has %d entries, properties has %d", len(itemRequired), len(itemProperties))
	}
	for name := range itemProperties {
		if !itemRequired[name] {
			t.Errorf("property %q is not required", name)
		}
	}

	for _, name := range []string{"detail", "matches", "due", "start", "end", "all_day", "location"} {
		property := objectField(t, itemProperties, name)
		types, ok := property["type"].([]any)
		if !ok || !containsValue(types, "null") {
			t.Errorf("property %q is not nullable: %v", name, property["type"])
		}
	}

	kind := objectField(t, itemProperties, "kind")
	enum, ok := kind["enum"].([]any)
	if !ok || !containsValue(enum, "task") || !containsValue(enum, "event") {
		t.Errorf("kind enum = %v, want task and event", kind["enum"])
	}
}

func stringSet(t *testing.T, value any) map[string]bool {
	t.Helper()
	list, ok := value.([]any)
	if !ok {
		t.Fatalf("value is %T, want []any", value)
	}
	set := make(map[string]bool, len(list))
	for _, entry := range list {
		text, ok := entry.(string)
		if !ok {
			t.Fatalf("entry is %T, want string", entry)
		}
		set[text] = true
	}
	return set
}

func objectField(t *testing.T, object map[string]any, name string) map[string]any {
	t.Helper()
	value, ok := object[name].(map[string]any)
	if !ok {
		t.Fatalf("field %q is %T, want object", name, object[name])
	}
	return value
}

func containsValue(values []any, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func TestExtractKeepsTheModelReasonAndRawReply(t *testing.T) {
	withReason := taskFields("Buy filter", "buy wet dry vac air filter", 0.55)
	withReason["reason"] = "  no date given  "
	withoutReason := taskFields("Call vet", "call vet", 0.9)
	reply := itemsReply(withReason, withoutReason)
	fake := &fakeCompleter{replies: []string{reply}}

	result := mustExtract(t, fake, testRequest(t, "buy wet dry vac air filter\ncall vet"))

	if len(result.Items) != 2 {
		t.Fatalf("items = %+v, want 2", result.Items)
	}
	if got := result.Items[0].Reason; got != "no date given" {
		t.Errorf("reason = %q, want the trimmed model reason", got)
	}
	if got := result.Items[1].Reason; got != "" {
		t.Errorf("reason without one = %q, want empty", got)
	}
	if result.Reply != reply {
		t.Errorf("reply = %q, want the raw model reply", result.Reply)
	}
}
