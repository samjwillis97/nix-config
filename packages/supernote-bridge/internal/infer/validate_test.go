package infer

import (
	"strings"
	"testing"
	"time"
)

const validationPage = `buy wet dry vac air filter
Call vet about Charlie Thursday 2pm
Annual review
Renew passport
New year planning
Conference
monitor the deploy
Tues standup`

func TestExtractValidation(t *testing.T) {
	tests := []struct {
		name         string
		pageText     string
		pageDate     time.Time
		reply        string
		wantItems    int
		wantRejected int
		wantReason   string
		check        func(t *testing.T, result Result)
	}{
		{
			name: "valid task with a date",
			reply: itemsReply(map[string]any{
				"kind": "task", "text": " Buy air filter ", "quote": "buy wet dry vac air filter",
				"detail": " the HEPA one ", "confidence": 0.9, "due": "2026-12-07",
			}),
			wantItems: 1,
			check: func(t *testing.T, result Result) {
				item := result.Items[0]
				if item.Kind != "task" {
					t.Errorf("kind = %q, want task", item.Kind)
				}
				if item.Text != "Buy air filter" {
					t.Errorf("text = %q, want trimmed title", item.Text)
				}
				if item.Detail != "the HEPA one" {
					t.Errorf("detail = %q, want trimmed detail", item.Detail)
				}
				if item.Quote != "buy wet dry vac air filter" {
					t.Errorf("quote = %q, want verbatim quote", item.Quote)
				}
				if item.Due == nil {
					t.Fatal("due is nil")
				}
				if got := item.Due.Format("2006-01-02"); got != "2026-12-07" {
					t.Errorf("due = %s, want 2026-12-07", got)
				}
				if item.DueHasTime {
					t.Error("DueHasTime = true for a date-only due")
				}
			},
		},
		{
			name: "valid task with a time",
			reply: itemsReply(map[string]any{
				"kind": "task", "text": "Renew passport", "quote": "Renew passport",
				"confidence": 0.8, "due": "2026-12-07T09:30",
			}),
			wantItems: 1,
			check: func(t *testing.T, result Result) {
				item := result.Items[0]
				if item.Due == nil {
					t.Fatal("due is nil")
				}
				if !item.DueHasTime {
					t.Error("DueHasTime = false for a due with a time")
				}
				if item.Due.Hour() != 9 || item.Due.Minute() != 30 {
					t.Errorf("due time = %s, want 09:30", item.Due.Format("15:04"))
				}
				if item.Due.Location().String() != "Australia/Sydney" {
					t.Errorf("due location = %s, want Australia/Sydney", item.Due.Location())
				}
			},
		},
		{
			name:      "confidence zero is valid",
			reply:     itemsReply(taskFields("Buy filter", "buy wet dry vac air filter", 0)),
			wantItems: 1,
		},
		{
			name:      "confidence one is valid",
			reply:     itemsReply(taskFields("Buy filter", "buy wet dry vac air filter", 1)),
			wantItems: 1,
		},
		{
			name: "invalid kind",
			reply: itemsReply(map[string]any{
				"kind": "note", "text": "A note", "quote": "Annual review", "confidence": 0.5,
			}),
			wantRejected: 1,
			wantReason:   "kind",
		},
		{
			name: "empty text",
			reply: itemsReply(map[string]any{
				"kind": "task", "text": "  ", "quote": "Annual review", "confidence": 0.5,
			}),
			wantRejected: 1,
			wantReason:   "text",
		},
		{
			name:         "confidence below zero",
			reply:        itemsReply(taskFields("Buy filter", "buy wet dry vac air filter", -0.1)),
			wantRejected: 1,
			wantReason:   "confidence",
		},
		{
			name:         "confidence above one",
			reply:        itemsReply(taskFields("Buy filter", "buy wet dry vac air filter", 1.1)),
			wantRejected: 1,
			wantReason:   "confidence",
		},
		{
			name:         "confidence string is not a number",
			reply:        itemsReply(taskFields("Buy filter", "buy wet dry vac air filter", "high")),
			wantRejected: 1,
			wantReason:   "confidence",
		},
		{
			name:         "hallucinated quote",
			reply:        itemsReply(taskFields("Buy milk", "buy milk", 0.9)),
			wantRejected: 1,
			wantReason:   "quote",
		},
		{
			name:      "quote normalises whitespace and case",
			pageText:  "Buy  Wet Dry Vac\nAir Filter",
			reply:     itemsReply(taskFields("Buy filter", "buy wet dry vac air filter", 0.9)),
			wantItems: 1,
		},
		{
			name: "event without a start",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Call vet", "quote": "Call vet about Charlie Thursday 2pm",
				"confidence": 0.9,
			}),
			wantRejected: 1,
			wantReason:   "start",
		},
		{
			name: "event with an invalid start",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Call vet", "quote": "Call vet about Charlie Thursday 2pm",
				"confidence": 0.9, "start": "Thursday 2pm",
			}),
			wantRejected: 1,
			wantReason:   "not a valid",
		},
		{
			name: "event start 364 days away",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Annual review", "quote": "Annual review",
				"confidence": 0.9, "start": "2027-12-05T10:00",
			}),
			wantItems: 1,
		},
		{
			name: "event start exactly 365 days away",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Annual review", "quote": "Annual review",
				"confidence": 0.9, "start": "2027-12-06T10:00",
			}),
			wantItems: 1,
		},
		{
			name: "event start 366 days away",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Annual review", "quote": "Annual review",
				"confidence": 0.9, "start": "2027-12-07T10:00",
			}),
			wantRejected: 1,
			wantReason:   "one year",
		},
		{
			name: "event end equal to start",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Call vet", "quote": "Call vet about Charlie Thursday 2pm",
				"confidence": 0.9, "start": "2026-12-10T10:00", "end": "2026-12-10T10:00",
			}),
			wantRejected: 1,
			wantReason:   "after start",
		},
		{
			name: "event end before start",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Call vet", "quote": "Call vet about Charlie Thursday 2pm",
				"confidence": 0.9, "start": "2026-12-10T10:00", "end": "2026-12-10T09:00",
			}),
			wantRejected: 1,
			wantReason:   "after start",
		},
		{
			name: "event end after start",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Call vet", "quote": "Call vet about Charlie Thursday 2pm",
				"confidence": 0.9, "start": "2026-12-10T10:00", "end": "2026-12-10T11:00",
			}),
			wantItems: 1,
			check: func(t *testing.T, result Result) {
				item := result.Items[0]
				if item.End.Hour() != 11 {
					t.Errorf("end = %s, want 11:00", item.End.Format("15:04"))
				}
				if item.AllDay {
					t.Error("AllDay = true for a timed event")
				}
			},
		},
		{
			name: "task due 364 days away",
			reply: itemsReply(map[string]any{
				"kind": "task", "text": "Renew passport", "quote": "Renew passport",
				"confidence": 0.9, "due": "2027-12-05",
			}),
			wantItems: 1,
		},
		{
			name: "task due exactly 365 days away",
			reply: itemsReply(map[string]any{
				"kind": "task", "text": "Renew passport", "quote": "Renew passport",
				"confidence": 0.9, "due": "2027-12-06",
			}),
			wantItems: 1,
		},
		{
			name: "task due 366 days away",
			reply: itemsReply(map[string]any{
				"kind": "task", "text": "Renew passport", "quote": "Renew passport",
				"confidence": 0.9, "due": "2027-12-07",
			}),
			wantRejected: 1,
			wantReason:   "one year",
		},
		{
			name: "weekday in quote matches event start",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Call vet", "quote": "Call vet about Charlie Thursday 2pm",
				"confidence": 0.9, "start": "2026-12-10T14:00",
			}),
			wantItems: 1,
		},
		{
			name: "weekday in quote mismatches event start",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Call vet", "quote": "Call vet about Charlie Thursday 2pm",
				"confidence": 0.9, "start": "2026-12-11T14:00",
			}),
			wantRejected: 1,
			wantReason:   "Thursday",
			check: func(t *testing.T, result Result) {
				if !strings.Contains(result.Rejected[0].Reason, "Friday") {
					t.Errorf("reason = %q, want the resolved Friday", result.Rejected[0].Reason)
				}
			},
		},
		{
			name: "weekday abbreviation matches event start",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Standup", "quote": "Tues standup",
				"confidence": 0.9, "start": "2026-12-08T09:00",
			}),
			wantItems: 1,
		},
		{
			name: "weekday abbreviation mismatches event start",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Standup", "quote": "Tues standup",
				"confidence": 0.9, "start": "2026-12-09T09:00",
			}),
			wantRejected: 1,
			wantReason:   "Tuesday",
		},
		{
			name: "weekday name needs a word boundary",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Monitor deploy", "quote": "monitor the deploy",
				"confidence": 0.9, "start": "2026-12-08T09:00",
			}),
			wantItems: 1,
		},
		{
			name:     "month and year boundary",
			pageDate: time.Date(2026, time.December, 30, 0, 0, 0, 0, time.UTC),
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "New year planning", "quote": "New year planning",
				"confidence": 0.9, "start": "2027-01-02T09:00",
			}),
			wantItems: 1,
			check: func(t *testing.T, result Result) {
				if got := result.Items[0].Start.Format("2006-01-02"); got != "2027-01-02" {
					t.Errorf("start = %s, want 2027-01-02", got)
				}
			},
		},
		{
			name:     "month and year boundary for task due",
			pageDate: time.Date(2026, time.December, 30, 0, 0, 0, 0, time.UTC),
			reply: itemsReply(map[string]any{
				"kind": "task", "text": "Renew passport", "quote": "Renew passport",
				"confidence": 0.9, "due": "2027-01-02",
			}),
			wantItems: 1,
		},
		{
			name: "all-day event",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Conference", "quote": "Conference",
				"confidence": 0.9, "start": "2026-12-10", "end": "2026-12-11", "all_day": true,
			}),
			wantItems: 1,
			check: func(t *testing.T, result Result) {
				item := result.Items[0]
				if !item.AllDay {
					t.Error("AllDay = false, want true")
				}
				if got := item.Start.Format("2006-01-02T15:04"); got != "2026-12-10T00:00" {
					t.Errorf("start = %s, want 2026-12-10T00:00", got)
				}
				if got := item.End.Format("2006-01-02T15:04"); got != "2026-12-11T00:00" {
					t.Errorf("end = %s, want 2026-12-11T00:00", got)
				}
			},
		},
		{
			name: "all-day event without an end",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Conference", "quote": "Conference",
				"confidence": 0.9, "start": "2026-12-10", "all_day": true,
			}),
			wantItems: 1,
			check: func(t *testing.T, result Result) {
				if !result.Items[0].End.IsZero() {
					t.Errorf("end = %s, want zero", result.Items[0].End)
				}
			},
		},
		{
			name: "event location",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Conference", "quote": "Conference",
				"confidence": 0.9, "start": "2026-12-10T09:00", "location": " Vet clinic ",
			}),
			wantItems: 1,
			check: func(t *testing.T, result Result) {
				if got := result.Items[0].Location; got != "Vet clinic" {
					t.Errorf("location = %q, want trimmed Vet clinic", got)
				}
			},
		},
		{
			name: "empty task due is absent",
			reply: itemsReply(map[string]any{
				"kind": "task", "text": "Renew passport", "quote": "Renew passport",
				"confidence": 0.9, "due": "",
			}),
			wantItems: 1,
			check: func(t *testing.T, result Result) {
				if result.Items[0].Due != nil {
					t.Errorf("due = %s, want nil", result.Items[0].Due)
				}
			},
		},
		{
			name: "task group title is trimmed",
			reply: itemsReply(map[string]any{
				"kind": "task", "text": "Renew passport", "quote": "Renew passport",
				"confidence": 0.9, "group": " Work ",
			}),
			wantItems: 1,
			check: func(t *testing.T, result Result) {
				if got := result.Items[0].Group; got != "Work" {
					t.Errorf("group = %q, want Work", got)
				}
			},
		},
		{
			name: "null task group is ungrouped",
			reply: itemsReply(map[string]any{
				"kind": "task", "text": "Renew passport", "quote": "Renew passport",
				"confidence": 0.9, "group": nil,
			}),
			wantItems: 1,
			check: func(t *testing.T, result Result) {
				if got := result.Items[0].Group; got != "" {
					t.Errorf("group = %q, want empty", got)
				}
			},
		},
		{
			name: "event group is ignored",
			reply: itemsReply(map[string]any{
				"kind": "event", "text": "Call vet", "quote": "Call vet about Charlie Thursday 2pm",
				"confidence": 0.9, "start": "2026-12-10T14:00", "group": "Work",
			}),
			wantItems: 1,
			check: func(t *testing.T, result Result) {
				if got := result.Items[0].Group; got != "" {
					t.Errorf("group = %q, want empty for an event", got)
				}
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := testRequest(t, validationPage)
			if tt.pageText != "" {
				req.PageText = tt.pageText
			}
			if !tt.pageDate.IsZero() {
				req.Today = tt.pageDate
			}
			fake := &fakeCompleter{replies: []string{tt.reply}}

			result := mustExtract(t, fake, req)
			if len(result.Items) != tt.wantItems {
				t.Errorf("items = %d, want %d (rejected: %+v)", len(result.Items), tt.wantItems, result.Rejected)
			}
			if len(result.Rejected) != tt.wantRejected {
				t.Errorf("rejected = %d, want %d (%+v)", len(result.Rejected), tt.wantRejected, result.Rejected)
			}
			if tt.wantReason != "" {
				if len(result.Rejected) == 0 {
					t.Fatalf("rejected is empty, want reason containing %q", tt.wantReason)
				}
				if !strings.Contains(result.Rejected[0].Reason, tt.wantReason) {
					t.Errorf("reason = %q, want it to contain %q", result.Rejected[0].Reason, tt.wantReason)
				}
			}
			if tt.check != nil {
				tt.check(t, result)
			}
		})
	}
}
