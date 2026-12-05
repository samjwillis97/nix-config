package caldav

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // make TZID parsing work without system zoneinfo
	"unicode/utf8"
)

const (
	icalProdID     = "-//samjwillis97//supernote-bridge//EN"
	icalTimeFormat = "20060102T150405Z"
	icalDateFormat = "20060102"
	icalFoldLimit  = 75
)

// Event is one VEVENT. For an all-day event Start and End are calendar dates
// and End is the last day the event covers, inclusive. In iCalendar an
// all-day event's DTEND is exclusive, so BuildEvent writes End+1 day and
// ParseEvent subtracts one day again.
type Event struct {
	UID         string
	Summary     string
	Description string
	Location    string
	Start       time.Time
	End         time.Time
	AllDay      bool
	Sequence    int
}

// Todo is one VTODO. DueAllDay selects VALUE=DATE for Due. Status is one of
// NEEDS-ACTION, COMPLETED, IN-PROCESS, or CANCELLED. Categories is treated as
// one TEXT value, so commas in it are escaped rather than treated as list
// separators.
type Todo struct {
	UID          string
	Summary      string
	Description  string
	Due          *time.Time
	DueAllDay    bool
	Completed    *time.Time
	Status       string
	Categories   string
	LastModified time.Time
	Sequence     int
}

// BuildEvent renders e as a complete VCALENDAR with one VEVENT. Timed values
// are written in UTC; all-day values use VALUE=DATE. A missing UID is
// generated.
func BuildEvent(e Event) string {
	uid := strings.TrimSpace(e.UID)
	if uid == "" {
		uid = newUID()
	}

	lines := []string{
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:" + icalProdID,
		"CALSCALE:GREGORIAN",
		"BEGIN:VEVENT",
		"UID:" + escapeText(uid),
		"DTSTAMP:" + nowStamp(),
		"SEQUENCE:" + strconv.Itoa(e.Sequence),
		"SUMMARY:" + escapeText(e.Summary),
	}
	if e.Description != "" {
		lines = append(lines, "DESCRIPTION:"+escapeText(e.Description))
	}
	if e.Location != "" {
		lines = append(lines, "LOCATION:"+escapeText(e.Location))
	}

	if e.AllDay {
		start := dateOnly(e.Start)
		end := dateOnly(e.End)
		if e.End.IsZero() {
			end = start
		}
		if end.Before(start) {
			end = start
		}
		lines = append(lines,
			"DTSTART;VALUE=DATE:"+start.Format(icalDateFormat),
			"DTEND;VALUE=DATE:"+end.AddDate(0, 0, 1).Format(icalDateFormat),
		)
	} else {
		if !e.Start.IsZero() {
			lines = append(lines, "DTSTART:"+e.Start.UTC().Format(icalTimeFormat))
		}
		if !e.End.IsZero() {
			lines = append(lines, "DTEND:"+e.End.UTC().Format(icalTimeFormat))
		}
	}

	lines = append(lines, "END:VEVENT", "END:VCALENDAR")
	return buildCalendar(lines)
}

// BuildTodo renders t as a complete VCALENDAR with one VTODO. An empty Status
// becomes NEEDS-ACTION. A missing UID is generated. LastModified defaults to
// the current time.
func BuildTodo(t Todo) string {
	uid := strings.TrimSpace(t.UID)
	if uid == "" {
		uid = newUID()
	}
	status := strings.ToUpper(strings.TrimSpace(t.Status))
	if status == "" {
		status = "NEEDS-ACTION"
	}
	lastModified := t.LastModified
	if lastModified.IsZero() {
		lastModified = time.Now().UTC()
	}

	lines := []string{
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:" + icalProdID,
		"CALSCALE:GREGORIAN",
		"BEGIN:VTODO",
		"UID:" + escapeText(uid),
		"DTSTAMP:" + nowStamp(),
		"LAST-MODIFIED:" + lastModified.UTC().Format(icalTimeFormat),
		"SEQUENCE:" + strconv.Itoa(t.Sequence),
		"SUMMARY:" + escapeText(t.Summary),
		"STATUS:" + status,
	}
	if t.Description != "" {
		lines = append(lines, "DESCRIPTION:"+escapeText(t.Description))
	}
	if t.Categories != "" {
		lines = append(lines, "CATEGORIES:"+escapeText(t.Categories))
	}
	if t.Due != nil {
		if t.DueAllDay {
			lines = append(lines, "DUE;VALUE=DATE:"+dateOnly(*t.Due).Format(icalDateFormat))
		} else {
			lines = append(lines, "DUE:"+t.Due.UTC().Format(icalTimeFormat))
		}
	}
	if t.Completed != nil {
		lines = append(lines, "COMPLETED:"+t.Completed.UTC().Format(icalTimeFormat))
	}

	lines = append(lines, "END:VTODO", "END:VCALENDAR")
	return buildCalendar(lines)
}

// ParseEvent reads the first VEVENT in data. Unknown properties and other
// components (VALARM, VTIMEZONE) are ignored. Timed values may be UTC,
// floating, or carry a TZID parameter naming a location known to
// time.LoadLocation; an unknown TZID is an error. For an all-day event the
// returned End is inclusive.
func ParseEvent(data string) (Event, error) {
	components, err := parseComponents(data)
	if err != nil {
		return Event{}, err
	}
	comp := findComponent(components, "VEVENT")
	if comp == nil {
		return Event{}, errors.New("caldav: no VEVENT in calendar data")
	}

	var event Event
	for _, prop := range comp.Props {
		switch prop.Name {
		case "UID":
			event.UID = unescapeText(prop.Value)
		case "SUMMARY":
			event.Summary = unescapeText(prop.Value)
		case "DESCRIPTION":
			event.Description = unescapeText(prop.Value)
		case "LOCATION":
			event.Location = unescapeText(prop.Value)
		case "SEQUENCE":
			if n, err := strconv.Atoi(strings.TrimSpace(prop.Value)); err == nil {
				event.Sequence = n
			}
		case "DTSTART":
			start, allDay, err := parseDateTime(prop, "DTSTART")
			if err != nil {
				return Event{}, err
			}
			event.Start = start
			event.AllDay = allDay
		case "DTEND":
			end, allDay, err := parseDateTime(prop, "DTEND")
			if err != nil {
				return Event{}, err
			}
			if allDay {
				end = end.AddDate(0, 0, -1)
			}
			event.End = end
		}
	}
	if event.Start.IsZero() {
		return Event{}, errors.New("caldav: VEVENT has no DTSTART")
	}
	if event.End.IsZero() {
		event.End = event.Start
	}
	return event, nil
}

// ParseTodo reads the first VTODO in data. Unknown properties and other
// components (VALARM, VTIMEZONE) are ignored. Timed values may be UTC,
// floating, or carry a TZID parameter; an unknown TZID is an error.
func ParseTodo(data string) (Todo, error) {
	components, err := parseComponents(data)
	if err != nil {
		return Todo{}, err
	}
	comp := findComponent(components, "VTODO")
	if comp == nil {
		return Todo{}, errors.New("caldav: no VTODO in calendar data")
	}

	var todo Todo
	for _, prop := range comp.Props {
		switch prop.Name {
		case "UID":
			todo.UID = unescapeText(prop.Value)
		case "SUMMARY":
			todo.Summary = unescapeText(prop.Value)
		case "DESCRIPTION":
			todo.Description = unescapeText(prop.Value)
		case "CATEGORIES":
			todo.Categories = unescapeText(prop.Value)
		case "STATUS":
			todo.Status = strings.ToUpper(strings.TrimSpace(prop.Value))
		case "SEQUENCE":
			if n, err := strconv.Atoi(strings.TrimSpace(prop.Value)); err == nil {
				todo.Sequence = n
			}
		case "DUE":
			due, allDay, err := parseDateTime(prop, "DUE")
			if err != nil {
				return Todo{}, err
			}
			todo.Due = &due
			todo.DueAllDay = allDay
		case "COMPLETED":
			completed, _, err := parseDateTime(prop, "COMPLETED")
			if err != nil {
				return Todo{}, err
			}
			todo.Completed = &completed
		case "LAST-MODIFIED":
			lastModified, _, err := parseDateTime(prop, "LAST-MODIFIED")
			if err != nil {
				return Todo{}, err
			}
			todo.LastModified = lastModified
		}
	}
	return todo, nil
}

type icalLine struct {
	Name   string
	Params map[string]string
	Value  string
}

type icalComponent struct {
	Name     string
	Props    []icalLine
	Children []*icalComponent
}

func parseComponents(data string) ([]*icalComponent, error) {
	lines := unfold(data)
	var roots []*icalComponent
	var stack []*icalComponent

	for _, raw := range lines {
		if strings.TrimSpace(raw) == "" {
			continue
		}
		line, err := parseLine(raw)
		if err != nil {
			return nil, err
		}
		switch line.Name {
		case "BEGIN":
			comp := &icalComponent{Name: strings.ToUpper(strings.TrimSpace(line.Value))}
			if len(stack) == 0 {
				roots = append(roots, comp)
			} else {
				parent := stack[len(stack)-1]
				parent.Children = append(parent.Children, comp)
			}
			stack = append(stack, comp)
		case "END":
			if len(stack) == 0 {
				return nil, fmt.Errorf("caldav: unexpected END:%s", strings.TrimSpace(line.Value))
			}
			stack = stack[:len(stack)-1]
		default:
			if len(stack) == 0 {
				continue
			}
			top := stack[len(stack)-1]
			top.Props = append(top.Props, line)
		}
	}
	if len(stack) != 0 {
		return nil, errors.New("caldav: unterminated iCalendar component")
	}
	return roots, nil
}

func parseLine(line string) (icalLine, error) {
	colon := -1
	quoted := false
	for i := 0; i < len(line); i++ {
		switch line[i] {
		case '"':
			quoted = !quoted
		case ':':
			if !quoted {
				colon = i
			}
		}
		if colon >= 0 {
			break
		}
	}
	if colon < 0 {
		return icalLine{}, fmt.Errorf("caldav: malformed iCalendar line %q", truncate(line, 80))
	}

	head := line[:colon]
	parts := splitOutsideQuotes(head, ';')
	if len(parts) == 0 || strings.TrimSpace(parts[0]) == "" {
		return icalLine{}, fmt.Errorf("caldav: malformed iCalendar line %q", truncate(line, 80))
	}
	parsed := icalLine{
		Name:   strings.ToUpper(strings.TrimSpace(parts[0])),
		Params: make(map[string]string, len(parts)-1),
		Value:  line[colon+1:],
	}
	for _, raw := range parts[1:] {
		name, value, ok := strings.Cut(raw, "=")
		if !ok {
			continue
		}
		name = strings.ToUpper(strings.TrimSpace(name))
		if name == "" {
			continue
		}
		parsed.Params[name] = unquote(strings.TrimSpace(value))
	}
	return parsed, nil
}

func splitOutsideQuotes(s string, separator byte) []string {
	var parts []string
	start := 0
	quoted := false
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '"':
			quoted = !quoted
		case separator:
			if !quoted {
				parts = append(parts, s[start:i])
				start = i + 1
			}
		}
	}
	parts = append(parts, s[start:])
	return parts
}

func unquote(s string) string {
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		return s[1 : len(s)-1]
	}
	return s
}

// unfold reverses iCalendar line folding. It accepts CRLF and bare LF input,
// and joins continuation lines that begin with a space or tab.
func unfold(data string) []string {
	data = strings.ReplaceAll(data, "\r\n", "\n")
	data = strings.ReplaceAll(data, "\r", "\n")
	raw := strings.Split(data, "\n")
	lines := make([]string, 0, len(raw))
	for _, line := range raw {
		if len(line) > 0 && (line[0] == ' ' || line[0] == '\t') && len(lines) > 0 {
			lines[len(lines)-1] += line[1:]
			continue
		}
		lines = append(lines, line)
	}
	return lines
}

func buildCalendar(lines []string) string {
	var b strings.Builder
	for _, line := range lines {
		b.WriteString(foldLine(line))
	}
	return b.String()
}

// foldLine splits one logical iCalendar line into physical lines of at most
// 75 octets, excluding CRLF, without splitting a UTF-8 encoding sequence.
// Continuation lines begin with one space, which counts toward the limit.
func foldLine(line string) string {
	var b strings.Builder
	first := true
	for {
		limit := icalFoldLimit
		if !first {
			limit-- // room for the leading space
		}
		if len(line) <= limit {
			if !first {
				b.WriteByte(' ')
			}
			b.WriteString(line)
			b.WriteString("\r\n")
			return b.String()
		}

		cut := limit
		for cut > 0 && !utf8.RuneStart(line[cut]) {
			cut--
		}
		if cut == 0 {
			// A rune longer than the limit cannot happen with UTF-8, but
			// never loop forever on malformed input.
			cut = limit
		}
		if !first {
			b.WriteByte(' ')
		}
		b.WriteString(line[:cut])
		b.WriteString("\r\n")
		line = line[cut:]
		first = false
	}
}

func escapeText(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	var b strings.Builder
	for _, r := range s {
		switch r {
		case '\\':
			b.WriteString(`\\`)
		case ';':
			b.WriteString(`\;`)
		case ',':
			b.WriteString(`\,`)
		case '\n':
			b.WriteString(`\n`)
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

func unescapeText(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] != '\\' || i+1 >= len(s) {
			b.WriteByte(s[i])
			continue
		}
		i++
		switch s[i] {
		case 'n', 'N':
			b.WriteByte('\n')
		case '\\':
			b.WriteByte('\\')
		case ';':
			b.WriteByte(';')
		case ',':
			b.WriteByte(',')
		default:
			b.WriteByte(s[i])
		}
	}
	return b.String()
}

func parseDateTime(prop icalLine, name string) (time.Time, bool, error) {
	value := strings.TrimSpace(prop.Value)
	if value == "" {
		return time.Time{}, false, fmt.Errorf("caldav: %s has an empty value", name)
	}

	valueType := strings.ToUpper(strings.TrimSpace(prop.Params["VALUE"]))
	if valueType == "DATE" || (len(value) == 8 && !strings.ContainsAny(value, "Tt")) {
		t, err := time.ParseInLocation(icalDateFormat, value, time.UTC)
		if err != nil {
			return time.Time{}, false, fmt.Errorf("caldav: %s: invalid DATE %q: %w", name, value, err)
		}
		return t, true, nil
	}

	if strings.HasSuffix(value, "Z") || strings.HasSuffix(value, "z") {
		t, err := time.Parse(icalTimeFormat, strings.ToUpper(value))
		if err != nil {
			return time.Time{}, false, fmt.Errorf("caldav: %s: invalid UTC date-time %q: %w", name, value, err)
		}
		return t.UTC(), false, nil
	}

	if tzid := strings.TrimSpace(prop.Params["TZID"]); tzid != "" {
		location, err := time.LoadLocation(strings.TrimPrefix(tzid, "/"))
		if err != nil {
			return time.Time{}, false, fmt.Errorf("caldav: %s: unknown TZID %q: %w", name, tzid, err)
		}
		t, err := time.ParseInLocation("20060102T150405", value, location)
		if err != nil {
			return time.Time{}, false, fmt.Errorf("caldav: %s: invalid date-time %q: %w", name, value, err)
		}
		return t, false, nil
	}

	// Floating time has no zone; use UTC so callers get a stable instant.
	t, err := time.ParseInLocation("20060102T150405", value, time.UTC)
	if err != nil {
		return time.Time{}, false, fmt.Errorf("caldav: %s: invalid floating date-time %q: %w", name, value, err)
	}
	return t, false, nil
}

func findComponent(components []*icalComponent, name string) *icalComponent {
	for _, comp := range components {
		if comp.Name == name {
			return comp
		}
		if found := findComponent(comp.Children, name); found != nil {
			return found
		}
	}
	return nil
}

func dateOnly(t time.Time) time.Time {
	year, month, day := t.Date()
	return time.Date(year, month, day, 0, 0, 0, 0, time.UTC)
}

func nowStamp() string {
	return time.Now().UTC().Format(icalTimeFormat)
}

func newUID() string {
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return fmt.Sprintf("%d@supernote-bridge", time.Now().UnixNano())
	}
	return hex.EncodeToString(random[:]) + "@supernote-bridge"
}

func truncate(s string, limit int) string {
	if len(s) <= limit {
		return s
	}
	return s[:limit] + "..."
}
