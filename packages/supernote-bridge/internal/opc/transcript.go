package opc

import (
	"bytes"
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var pageHeaderPattern = regexp.MustCompile(`(?i)^---\s*page\s+([0-9]+)\s*---$`)

// parseTranscriptPayload accepts the structured or textual JSON shapes a
// transcript tool may return: an object with transcript or pages, an array of
// pages, or a JSON string. ok reports whether the input was one of those
// shapes.
func parseTranscriptPayload(raw []byte) ([]Page, bool, error) {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || bytes.Equal(raw, []byte("null")) {
		return nil, false, nil
	}

	switch raw[0] {
	case '{':
		var payload struct {
			Transcript string `json:"transcript"`
			Pages      []Page `json:"pages"`
		}
		if err := json.Unmarshal(raw, &payload); err != nil {
			return nil, false, err
		}
		if payload.Pages != nil {
			return payload.Pages, true, nil
		}
		if payload.Transcript != "" {
			return parseTranscript(payload.Transcript), true, nil
		}
		return nil, false, nil
	case '[':
		var pages []Page
		if err := json.Unmarshal(raw, &pages); err != nil {
			return nil, false, err
		}
		return pages, true, nil
	case '"':
		var transcript string
		if err := json.Unmarshal(raw, &transcript); err != nil {
			return nil, false, err
		}
		return parseTranscript(transcript), true, nil
	default:
		return nil, false, nil
	}
}

// parseTranscript parses the formatted transcript returned by OPC:
//
//	--- Page 1 ---
//	Notebook Filename: ...
//	Page ID: ...
//	---
//	page text
//
// Header lines are optional, and text without page markers becomes a single
// page. Index is zero-based.
func parseTranscript(text string) []Page {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	lines := strings.Split(text, "\n")

	type marker struct {
		line   int
		number int
	}
	var markers []marker
	for index, line := range lines {
		match := pageHeaderPattern.FindStringSubmatch(strings.TrimSpace(line))
		if match == nil {
			continue
		}
		number, err := strconv.Atoi(match[1])
		if err != nil {
			continue
		}
		markers = append(markers, marker{line: index, number: number})
	}

	if len(markers) == 0 {
		body := strings.TrimSpace(text)
		if body == "" {
			return nil
		}
		return []Page{{Text: body}}
	}

	pages := make([]Page, 0, len(markers))
	for index, current := range markers {
		end := len(lines)
		if index+1 < len(markers) {
			end = markers[index+1].line
		}

		page := Page{Index: current.number - 1}
		if page.Index < 0 {
			page.Index = index
		}

		bodyStart := -1
		for line := current.line + 1; line < end; line++ {
			trimmed := strings.TrimSpace(lines[line])
			if trimmed == "---" {
				bodyStart = line + 1
				break
			}
			if id, ok := pageID(trimmed); ok {
				page.ID = id
			}
			if date, ok := pageDate(trimmed); ok {
				page.Date = date
			}
		}
		if bodyStart == -1 {
			// Tolerate a page without the closing header rule: skip recognised
			// header lines and treat the rest as body text.
			bodyStart = current.line + 1
			for bodyStart < end && isTranscriptHeader(strings.TrimSpace(lines[bodyStart])) {
				trimmed := strings.TrimSpace(lines[bodyStart])
				if id, ok := pageID(trimmed); ok {
					page.ID = id
				}
				if date, ok := pageDate(trimmed); ok {
					page.Date = date
				}
				bodyStart++
			}
		}

		page.Text = strings.TrimSpace(strings.Join(lines[bodyStart:end], "\n"))
		pages = append(pages, page)
	}
	return pages
}

func pageID(line string) (string, bool) {
	const prefix = "page id:"
	if len(line) < len(prefix) || !strings.EqualFold(line[:len(prefix)], prefix) {
		return "", false
	}
	return strings.TrimSpace(line[len(prefix):]), true
}

// pageDate reads a page date header such as "Page Date (Inferred): 2026-12-04"
// and returns the date only when it is a valid YYYY-MM-DD value.
func pageDate(line string) (string, bool) {
	const prefix = "page date"
	if len(line) < len(prefix) || !strings.EqualFold(line[:len(prefix)], prefix) {
		return "", false
	}
	_, value, ok := strings.Cut(line, ":")
	if !ok {
		return "", false
	}
	value = strings.TrimSpace(value)
	if _, err := time.Parse("2006-01-02", value); err != nil {
		return "", false
	}
	return value, true
}

func isTranscriptHeader(line string) bool {
	for _, prefix := range []string{"notebook filename:", "notebook created:", "page id:", "page date"} {
		if len(line) >= len(prefix) && strings.EqualFold(line[:len(prefix)], prefix) {
			return true
		}
	}
	return false
}
