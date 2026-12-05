package caldav

import (
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestBuildEventRoundTripTimed(t *testing.T) {
	start := time.Date(2026, 12, 10, 3, 0, 0, 0, time.UTC)
	end := time.Date(2026, 12, 10, 4, 30, 0, 0, time.UTC)
	event := Event{
		UID:         "event-1@example.test",
		Summary:     "Dinner, with friends; and more",
		Description: "Line one\nLine two",
		Location:    "Café",
		Start:       start,
		End:         end,
		Sequence:    4,
	}

	data := BuildEvent(event)
	if !strings.HasPrefix(data, "BEGIN:VCALENDAR\r\n") {
		t.Fatalf("BuildEvent does not start with a CRLF-terminated VCALENDAR:\n%q", data)
	}
	if !strings.HasSuffix(data, "END:VCALENDAR\r\n") {
		t.Fatalf("BuildEvent does not end with a CRLF-terminated VCALENDAR:\n%q", data)
	}
	if strings.Count(data, "\n") != strings.Count(data, "\r\n") {
		t.Fatalf("BuildEvent contains a bare LF:\n%q", data)
	}
	if !strings.Contains(data, "DTSTART:20261210T030000Z\r\n") {
		t.Fatalf("timed DTSTART is not UTC:\n%s", data)
	}
	if !strings.Contains(data, "DTEND:20261210T043000Z\r\n") {
		t.Fatalf("timed DTEND is not UTC:\n%s", data)
	}

	parsed, err := ParseEvent(data)
	if err != nil {
		t.Fatalf("ParseEvent: %v", err)
	}
	if parsed.UID != event.UID || parsed.Summary != event.Summary || parsed.Description != event.Description || parsed.Location != event.Location {
		t.Errorf("parsed event text fields = %+v", parsed)
	}
	if !parsed.Start.Equal(start) || !parsed.End.Equal(end) {
		t.Errorf("parsed event times = %v..%v, want %v..%v", parsed.Start, parsed.End, start, end)
	}
	if parsed.AllDay {
		t.Error("timed event parsed as all-day")
	}
	if parsed.Sequence != 4 {
		t.Errorf("parsed Sequence = %d, want 4", parsed.Sequence)
	}
}

func TestBuildEventAllDayEndIsInclusive(t *testing.T) {
	start := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	end := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)

	data := BuildEvent(Event{UID: "multi-day", Summary: "Trip", Start: start, End: end, AllDay: true})
	if !strings.Contains(data, "DTSTART;VALUE=DATE:20261210\r\n") {
		t.Fatalf("all-day DTSTART missing:\n%s", data)
	}
	// The Go End is inclusive (the 12th); iCalendar DTEND is exclusive.
	if !strings.Contains(data, "DTEND;VALUE=DATE:20261213\r\n") {
		t.Fatalf("all-day DTEND is not exclusive:\n%s", data)
	}
	parsed, err := ParseEvent(data)
	if err != nil {
		t.Fatalf("ParseEvent: %v", err)
	}
	if !parsed.AllDay {
		t.Fatal("all-day event parsed as timed")
	}
	if !parsed.Start.Equal(start) || !parsed.End.Equal(end) {
		t.Fatalf("parsed all-day range = %v..%v, want %v..%v", parsed.Start, parsed.End, start, end)
	}

	singleStart := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	single := BuildEvent(Event{UID: "single-day", Summary: "One day", Start: singleStart, End: singleStart, AllDay: true})
	if !strings.Contains(single, "DTEND;VALUE=DATE:20261211\r\n") {
		t.Fatalf("single-day DTEND is not the next day:\n%s", single)
	}
	parsedSingle, err := ParseEvent(single)
	if err != nil {
		t.Fatalf("ParseEvent single-day: %v", err)
	}
	if !parsedSingle.Start.Equal(singleStart) || !parsedSingle.End.Equal(singleStart) {
		t.Fatalf("parsed single-day range = %v..%v, want %v..%v", parsedSingle.Start, parsedSingle.End, singleStart, singleStart)
	}
}

func TestBuildTodoRoundTrip(t *testing.T) {
	due := time.Date(2026, 12, 10, 6, 0, 0, 0, time.UTC)
	completed := time.Date(2026, 12, 9, 22, 30, 0, 0, time.UTC)
	lastModified := time.Date(2026, 12, 9, 22, 31, 0, 0, time.UTC)
	todo := Todo{
		UID:          "todo-1@example.test",
		Summary:      "Buy milk, eggs; bread",
		Description:  "From the corner shop\nSecond line",
		Due:          &due,
		Completed:    &completed,
		Status:       "COMPLETED",
		Categories:   "Home,Errands",
		LastModified: lastModified,
		Sequence:     3,
	}

	data := BuildTodo(todo)
	if !strings.Contains(data, "BEGIN:VTODO\r\n") || !strings.Contains(data, "END:VTODO\r\n") {
		t.Fatalf("BuildTodo has no VTODO component:\n%s", data)
	}
	if !strings.Contains(data, "DUE:20261210T060000Z\r\n") {
		t.Fatalf("DUE is not UTC:\n%s", data)
	}
	if !strings.Contains(data, "COMPLETED:20261209T223000Z\r\n") {
		t.Fatalf("COMPLETED is not UTC:\n%s", data)
	}
	if !strings.Contains(data, "LAST-MODIFIED:20261209T223100Z\r\n") {
		t.Fatalf("LAST-MODIFIED is not UTC:\n%s", data)
	}

	parsed, err := ParseTodo(data)
	if err != nil {
		t.Fatalf("ParseTodo: %v", err)
	}
	if parsed.UID != todo.UID || parsed.Summary != todo.Summary || parsed.Description != todo.Description {
		t.Errorf("parsed todo text fields = %+v", parsed)
	}
	if parsed.Due == nil || !parsed.Due.Equal(due) {
		t.Errorf("parsed Due = %v, want %v", parsed.Due, due)
	}
	if parsed.DueAllDay {
		t.Error("timed DUE parsed as all-day")
	}
	if parsed.Completed == nil || !parsed.Completed.Equal(completed) {
		t.Errorf("parsed Completed = %v, want %v", parsed.Completed, completed)
	}
	if parsed.Status != "COMPLETED" || parsed.Sequence != 3 {
		t.Errorf("parsed Status/Sequence = %q/%d", parsed.Status, parsed.Sequence)
	}
	if parsed.Categories != "Home,Errands" {
		t.Errorf("parsed Categories = %q", parsed.Categories)
	}
	if !parsed.LastModified.Equal(lastModified) {
		t.Errorf("parsed LastModified = %v, want %v", parsed.LastModified, lastModified)
	}
}

func TestBuildTodoAllDayDue(t *testing.T) {
	due := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	data := BuildTodo(Todo{UID: "all-day-due", Summary: "Renew", Due: &due, DueAllDay: true, Status: "NEEDS-ACTION"})
	if !strings.Contains(data, "DUE;VALUE=DATE:20261210\r\n") {
		t.Fatalf("all-day DUE missing:\n%s", data)
	}
	parsed, err := ParseTodo(data)
	if err != nil {
		t.Fatalf("ParseTodo: %v", err)
	}
	if !parsed.DueAllDay || parsed.Due == nil || !parsed.Due.Equal(due) {
		t.Fatalf("parsed due = %v allDay=%v", parsed.Due, parsed.DueAllDay)
	}
}

func TestFoldingLongNonASCIISummary(t *testing.T) {
	summary := strings.Repeat("é", 200) + strings.Repeat("🙂", 20)
	data := BuildEvent(Event{
		UID:     "fold@example.test",
		Summary: summary,
		Start:   time.Date(2026, 12, 10, 3, 0, 0, 0, time.UTC),
		End:     time.Date(2026, 12, 10, 4, 0, 0, 0, time.UTC),
	})

	physical := strings.Split(strings.TrimSuffix(data, "\r\n"), "\r\n")
	folded := 0
	for i, line := range physical {
		if len(line) > 75 {
			t.Fatalf("physical line %d is %d octets, want at most 75: %q", i, len(line), line)
		}
		if !utf8.ValidString(line) {
			t.Fatalf("physical line %d splits a UTF-8 rune: %q", i, line)
		}
		if strings.HasPrefix(line, " ") {
			folded++
		}
	}
	if folded == 0 {
		t.Fatal("long summary was not folded")
	}

	parsed, err := ParseEvent(data)
	if err != nil {
		t.Fatalf("ParseEvent: %v", err)
	}
	if parsed.Summary != summary {
		t.Fatalf("parsed summary length = %d, want %d", len(parsed.Summary), len(summary))
	}
}

func TestTextEscapingRoundTrip(t *testing.T) {
	summary := "Comma, semicolon; backslash\\ newline\nnext"
	description := "one\ntwo, three; four\\five"
	data := BuildEvent(Event{
		UID:         "escape@example.test",
		Summary:     summary,
		Description: description,
		Start:       time.Date(2026, 12, 10, 3, 0, 0, 0, time.UTC),
		End:         time.Date(2026, 12, 10, 4, 0, 0, 0, time.UTC),
	})
	if !strings.Contains(data, `SUMMARY:Comma\, semicolon\; backslash\\ newline\nnext`) {
		t.Fatalf("summary is not TEXT-escaped:\n%s", data)
	}
	if !strings.Contains(data, `DESCRIPTION:one\ntwo\, three\; four\\five`) {
		t.Fatalf("description is not TEXT-escaped:\n%s", data)
	}
	parsed, err := ParseEvent(data)
	if err != nil {
		t.Fatalf("ParseEvent: %v", err)
	}
	if parsed.Summary != summary || parsed.Description != description {
		t.Fatalf("parsed text = %q / %q, want %q / %q", parsed.Summary, parsed.Description, summary, description)
	}
}

func TestParseRealWorldTodo(t *testing.T) {
	data := strings.Join([]string{
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//Fastmail//CalDAV Client//EN",
		"BEGIN:VTIMEZONE",
		"TZID:Australia/Sydney",
		"BEGIN:STANDARD",
		"DTSTART:19700405T030000",
		"TZOFFSETFROM:+1100",
		"TZOFFSETTO:+1000",
		"TZNAME:AEST",
		"END:STANDARD",
		"END:VTIMEZONE",
		"BEGIN:VTODO",
		"UID:task-123@fastmail.com",
		"DTSTAMP:20261201T010203Z",
		"SUMMARY:Buy milk\\, eggs\\; bread",
		"DESCRIPTION:Line one\\nLine two",
		"DUE;TZID=Australia/Sydney:20261210T170000",
		"STATUS:NEEDS-ACTION",
		"CATEGORIES:Home,Shopping",
		"LAST-MODIFIED:20261201T010203Z",
		"SEQUENCE:2",
		"X-FASTMAIL-CUSTOM:ignored",
		"BEGIN:VALARM",
		"ACTION:DISPLAY",
		"TRIGGER:-PT30M",
		"DESCRIPTION:Reminder",
		"END:VALARM",
		"END:VTODO",
		"END:VCALENDAR",
		"",
	}, "\r\n")

	todo, err := ParseTodo(data)
	if err != nil {
		t.Fatalf("ParseTodo: %v", err)
	}
	if todo.UID != "task-123@fastmail.com" {
		t.Errorf("UID = %q", todo.UID)
	}
	if todo.Summary != "Buy milk, eggs; bread" {
		t.Errorf("Summary = %q", todo.Summary)
	}
	// The VTODO's DESCRIPTION must win over the VALARM's DESCRIPTION.
	if todo.Description != "Line one\nLine two" {
		t.Errorf("Description = %q", todo.Description)
	}
	if todo.Categories != "Home,Shopping" {
		t.Errorf("Categories = %q", todo.Categories)
	}
	if todo.Status != "NEEDS-ACTION" || todo.Sequence != 2 {
		t.Errorf("Status/Sequence = %q/%d", todo.Status, todo.Sequence)
	}
	location, err := time.LoadLocation("Australia/Sydney")
	if err != nil {
		t.Fatalf("LoadLocation: %v", err)
	}
	wantDue := time.Date(2026, 12, 10, 17, 0, 0, 0, location)
	if todo.Due == nil || !todo.Due.Equal(wantDue) {
		t.Errorf("Due = %v, want %v", todo.Due, wantDue)
	}
	if todo.DueAllDay {
		t.Error("TZID DUE parsed as all-day")
	}
	wantModified := time.Date(2026, 12, 1, 1, 2, 3, 0, time.UTC)
	if !todo.LastModified.Equal(wantModified) {
		t.Errorf("LastModified = %v, want %v", todo.LastModified, wantModified)
	}
}

func TestParseEventTZIDAndBuildUTC(t *testing.T) {
	data := strings.Join([]string{
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"BEGIN:VEVENT",
		"UID:tzid@example.test",
		"SUMMARY:Sydney meeting",
		"DTSTART;TZID=Australia/Sydney:20261210T140000",
		`DTEND;TZID="Australia/Sydney":20261210T150000`,
		"END:VEVENT",
		"END:VCALENDAR",
		"",
	}, "\r\n")

	event, err := ParseEvent(data)
	if err != nil {
		t.Fatalf("ParseEvent: %v", err)
	}
	location, err := time.LoadLocation("Australia/Sydney")
	if err != nil {
		t.Fatalf("LoadLocation: %v", err)
	}
	wantStart := time.Date(2026, 12, 10, 14, 0, 0, 0, location)
	wantEnd := time.Date(2026, 12, 10, 15, 0, 0, 0, location)
	if !event.Start.Equal(wantStart) || !event.End.Equal(wantEnd) {
		t.Fatalf("parsed range = %v..%v, want %v..%v", event.Start, event.End, wantStart, wantEnd)
	}
	if event.AllDay {
		t.Fatal("TZID event parsed as all-day")
	}

	rebuilt := BuildEvent(event)
	// December is AEDT (UTC+11), so 14:00 local is 03:00 UTC.
	if !strings.Contains(rebuilt, "DTSTART:20261210T030000Z\r\n") {
		t.Fatalf("rebuilt TZID event is not UTC:\n%s", rebuilt)
	}
}

func TestParseFloatingTime(t *testing.T) {
	data := strings.Join([]string{
		"BEGIN:VCALENDAR",
		"BEGIN:VEVENT",
		"UID:floating@example.test",
		"SUMMARY:Floating",
		"DTSTART:20261210T140000",
		"END:VEVENT",
		"END:VCALENDAR",
		"",
	}, "\r\n")
	event, err := ParseEvent(data)
	if err != nil {
		t.Fatalf("ParseEvent: %v", err)
	}
	want := time.Date(2026, 12, 10, 14, 0, 0, 0, time.UTC)
	if !event.Start.Equal(want) {
		t.Fatalf("floating DTSTART = %v, want %v", event.Start, want)
	}
	if !event.End.Equal(want) {
		t.Fatalf("missing DTEND should make End = Start, got %v", event.End)
	}
}

func TestParseUnknownTZIDFailsClearly(t *testing.T) {
	data := strings.Join([]string{
		"BEGIN:VCALENDAR",
		"BEGIN:VEVENT",
		"UID:bad-tzid@example.test",
		"SUMMARY:Bad zone",
		"DTSTART;TZID=Not/AZone:20261210T140000",
		"END:VEVENT",
		"END:VCALENDAR",
		"",
	}, "\r\n")
	_, err := ParseEvent(data)
	if err == nil {
		t.Fatal("ParseEvent accepted an unknown TZID")
	}
	if !strings.Contains(err.Error(), "unknown TZID") || !strings.Contains(err.Error(), "Not/AZone") {
		t.Fatalf("error = %v, want a clear unknown TZID error", err)
	}
}

func TestParseTodoUnfoldsLines(t *testing.T) {
	data := strings.Join([]string{
		"BEGIN:VCALENDAR",
		"BEGIN:VTODO",
		"UID:folded@example.test",
		"SUMMARY:This summary is long enough to be folded across",
		"  two physical lines",
		"END:VTODO",
		"END:VCALENDAR",
		"",
	}, "\r\n")
	todo, err := ParseTodo(data)
	if err != nil {
		t.Fatalf("ParseTodo: %v", err)
	}
	want := "This summary is long enough to be folded across two physical lines"
	if todo.Summary != want {
		t.Fatalf("Summary = %q, want %q", todo.Summary, want)
	}
}

func TestParseTodoRequiresVTODO(t *testing.T) {
	data := "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
	if _, err := ParseTodo(data); err == nil {
		t.Fatal("ParseTodo accepted calendar data without a VTODO")
	}
}
