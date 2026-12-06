package infer

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"
)

// maxItemDistanceDays is how far a task due date or event start may be from
// today. Comparing calendar days avoids DST making a year 365 days
// long or short.
const maxItemDistanceDays = 365

var weekdayPattern = regexp.MustCompile(`(?i)\b(monday|mon|tuesday|tues|tue|wednesday|weds|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|sunday|sun)\b`)

var weekdayNames = map[string]time.Weekday{
	"monday":    time.Monday,
	"mon":       time.Monday,
	"tuesday":   time.Tuesday,
	"tues":      time.Tuesday,
	"tue":       time.Tuesday,
	"wednesday": time.Wednesday,
	"weds":      time.Wednesday,
	"wed":       time.Wednesday,
	"thursday":  time.Thursday,
	"thurs":     time.Thursday,
	"thur":      time.Thursday,
	"thu":       time.Thursday,
	"friday":    time.Friday,
	"fri":       time.Friday,
	"saturday":  time.Saturday,
	"sat":       time.Saturday,
	"sunday":    time.Sunday,
	"sun":       time.Sunday,
}

// validateItems turns the model's raw items into Items and Rejected entries in
// model order.
func validateItems(rawItems []json.RawMessage, req Request) Result {
	existing := make(map[string]struct{}, len(req.Existing))
	for _, item := range req.Existing {
		if id := strings.TrimSpace(item.ID); id != "" {
			existing[id] = struct{}{}
		}
	}

	page := referenceDate(req)
	normalizedPage := normalizeText(req.PageText)

	var result Result
	for _, raw := range rawItems {
		item, reason := validateItem(raw, req.Loc, page, normalizedPage, existing)
		if reason != "" {
			result.Rejected = append(result.Rejected, Rejected{Raw: raw, Reason: reason})
			continue
		}
		result.Items = append(result.Items, item)
	}
	return result
}

func validateItem(raw json.RawMessage, loc *time.Location, page time.Time, normalizedPage string, existing map[string]struct{}) (Item, string) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return Item{}, "item is not a JSON object"
	}

	var parsed rawItem
	if err := json.Unmarshal(trimmed, &parsed); err != nil {
		return Item{}, fmt.Sprintf("item is not valid: %v", err)
	}

	kind := strings.ToLower(strings.TrimSpace(parsed.Kind))
	if kind != "task" && kind != "event" {
		return Item{}, fmt.Sprintf("kind %q is not task or event", parsed.Kind)
	}

	text := strings.TrimSpace(parsed.Text)
	if text == "" {
		return Item{}, "text is empty"
	}

	confidence := float64(parsed.Confidence)
	if confidence < 0 || confidence > 1 {
		return Item{}, fmt.Sprintf("confidence %v is outside [0,1]", confidence)
	}

	quote := strings.TrimSpace(parsed.Quote)
	if quote == "" {
		return Item{}, "quote is empty"
	}
	if !strings.Contains(normalizedPage, normalizeText(quote)) {
		return Item{}, "quote does not appear in the page text"
	}

	item := Item{
		Kind:       kind,
		Text:       text,
		Quote:      parsed.Quote,
		Confidence: confidence,
	}
	if parsed.Reason != nil {
		item.Reason = strings.TrimSpace(*parsed.Reason)
	}
	if parsed.Detail != nil {
		item.Detail = strings.TrimSpace(*parsed.Detail)
	}
	if parsed.Matches != nil {
		matches := strings.TrimSpace(*parsed.Matches)
		if _, ok := existing[matches]; ok {
			item.Matches = matches
		}
	}
	if kind == "task" && parsed.Group != nil {
		item.Group = strings.TrimSpace(*parsed.Group)
	}

	switch kind {
	case "task":
		due, hasTime, reason := parseOptionalTime(parsed.Due, loc)
		if reason != "" {
			return Item{}, "due " + reason
		}
		if due != nil {
			if abs(daysBetween(page, *due)) > maxItemDistanceDays {
				return Item{}, fmt.Sprintf("due %s is more than one year from today", due.Format("2006-01-02"))
			}
			if reason := weekdayMismatch(quote, *due); reason != "" {
				return Item{}, reason
			}
			item.Due = due
			item.DueHasTime = hasTime
		}
	case "event":
		start, _, reason := parseOptionalTime(parsed.Start, loc)
		if reason != "" {
			return Item{}, "start " + reason
		}
		if start == nil {
			return Item{}, "event start is required"
		}
		if abs(daysBetween(page, *start)) > maxItemDistanceDays {
			return Item{}, fmt.Sprintf("start %s is more than one year from today", start.Format("2006-01-02"))
		}

		item.Start = *start
		if parsed.AllDay != nil {
			item.AllDay = *parsed.AllDay
		}

		end, _, reason := parseOptionalTime(parsed.End, loc)
		if reason != "" {
			return Item{}, "end " + reason
		}
		if end != nil {
			if !end.After(*start) {
				return Item{}, "event end must be after start"
			}
			item.End = *end
		}

		if parsed.Location != nil {
			item.Location = strings.TrimSpace(*parsed.Location)
		}
		if reason := weekdayMismatch(quote, *start); reason != "" {
			return Item{}, reason
		}
	}

	return item, ""
}

// parseOptionalTime parses a nullable date or date-time in loc. hasTime reports
// whether the value included a time. The reason is empty on success and on an
// absent value.
func parseOptionalTime(value *string, loc *time.Location) (parsed *time.Time, hasTime bool, reason string) {
	if value == nil || strings.TrimSpace(*value) == "" {
		return nil, false, ""
	}

	text := strings.TrimSpace(*value)
	for _, layout := range []string{"2006-01-02T15:04:05", "2006-01-02T15:04", "2006-01-02"} {
		when, err := time.ParseInLocation(layout, text, loc)
		if err != nil {
			continue
		}
		return &when, layout != "2006-01-02", ""
	}
	return nil, false, fmt.Sprintf("%q is not a valid date or time", text)
}

// daysBetween returns the whole calendar days from one date to another,
// ignoring their times and locations.
func daysBetween(from, to time.Time) int {
	start := time.Date(from.Year(), from.Month(), from.Day(), 0, 0, 0, 0, time.UTC)
	end := time.Date(to.Year(), to.Month(), to.Day(), 0, 0, 0, 0, time.UTC)
	return int(end.Sub(start) / (24 * time.Hour))
}

// weekdayMismatch reports whether quote names a weekday that does not match
// the resolved date. A quote with no weekday, or one naming the resolved
// weekday, is fine.
func weekdayMismatch(quote string, resolved time.Time) string {
	mentioned := weekdaysIn(quote)
	if len(mentioned) == 0 {
		return ""
	}
	for _, day := range mentioned {
		if day == resolved.Weekday() {
			return ""
		}
	}

	names := make([]string, len(mentioned))
	for i, day := range mentioned {
		names[i] = day.String()
	}
	return fmt.Sprintf("quote mentions %s but the resolved date %s is a %s",
		strings.Join(names, " or "), resolved.Format("2006-01-02"), resolved.Weekday().String())
}

func weekdaysIn(quote string) []time.Weekday {
	var days []time.Weekday
	seen := make(map[time.Weekday]bool)
	for _, match := range weekdayPattern.FindAllString(quote, -1) {
		day, ok := weekdayNames[strings.ToLower(match)]
		if !ok || seen[day] {
			continue
		}
		seen[day] = true
		days = append(days, day)
	}
	return days
}

func normalizeText(text string) string {
	return strings.ToLower(strings.Join(strings.Fields(text), " "))
}

func abs(value int) int {
	if value < 0 {
		return -value
	}
	return value
}
