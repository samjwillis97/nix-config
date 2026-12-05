package opc

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"testing"
)

func TestGetNotebookTranscriptPrefersStructuredContent(t *testing.T) {
	const transcript = `--- Page 1 ---
Notebook Filename: 20261204_094711.note
Page ID: P20261204094722529879H4A7GUuQNai5
---
hello
`
	fake, server := newFakeServer(t, "json")
	fake.onTool = func(name string, args map[string]any) toolReply {
		if name != "get_notebook_transcript" {
			t.Errorf("tool name = %q", name)
		}
		if got := args["file_id"]; got != "123" {
			t.Errorf("file_id = %#v, want 123", got)
		}
		return toolReply{
			Text: "ignored because structuredContent is preferred",
			Structured: map[string]any{
				"success":    true,
				"transcript": transcript,
			},
		}
	}
	client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

	pages, err := client.GetNotebookTranscript(context.Background(), "123")
	if err != nil {
		t.Fatalf("GetNotebookTranscript() error = %v", err)
	}
	want := []Page{{ID: "P20261204094722529879H4A7GUuQNai5", Index: 0, Text: "hello"}}
	if !reflect.DeepEqual(pages, want) {
		t.Errorf("pages = %#v, want %#v", pages, want)
	}
}

func TestGetNotebookTranscriptTextFallback(t *testing.T) {
	const transcript = `--- Page 1 ---
Page ID: P1
---
hello
`
	jsonEnvelope, err := json.Marshal(map[string]any{"success": true, "transcript": transcript})
	if err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		name string
		text string
	}{
		{name: "JSON envelope", text: string(jsonEnvelope)},
		{name: "raw transcript", text: transcript},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fake, server := newFakeServer(t, "json")
			fake.onTool = func(name string, args map[string]any) toolReply {
				return toolReply{Text: test.text}
			}
			client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

			pages, err := client.GetNotebookTranscript(context.Background(), "123")
			if err != nil {
				t.Fatalf("GetNotebookTranscript() error = %v", err)
			}
			want := []Page{{ID: "P1", Index: 0, Text: "hello"}}
			if !reflect.DeepEqual(pages, want) {
				t.Errorf("pages = %#v, want %#v", pages, want)
			}
		})
	}
}

func TestTranscriptParsing(t *testing.T) {
	tests := []struct {
		name       string
		transcript string
		want       []Page
	}{
		{
			name: "multiple pages and blank lines",
			transcript: `--- Page 1 ---
Notebook Filename: 20261204_094711.note
Notebook Created: 2026-12-04 09:49:23
Page ID: P20261204094722529879H4A7GUuQNai5
Page Date (Inferred): 2026-12-04
---
First page line one
First page line two

--- Page 2 ---
Notebook Filename: 20261204_094711.note
Extra Header: ignored
Page ID: P2
---
Second page

with a blank line
`,
			want: []Page{
				{
					ID:    "P20261204094722529879H4A7GUuQNai5",
					Index: 0,
					Text:  "First page line one\nFirst page line two",
					Date:  "2026-12-04",
				},
				{
					ID:    "P2",
					Index: 1,
					Text:  "Second page\n\nwith a blank line",
				},
			},
		},
		{
			name: "missing header",
			transcript: `--- Page 1 ---
---
Body only
`,
			want: []Page{{Index: 0, Text: "Body only"}},
		},
		{
			name:       "no page markers",
			transcript: "Just some text\non two lines\n",
			want:       []Page{{Index: 0, Text: "Just some text\non two lines"}},
		},
		{
			name: "page numbers are zero based",
			transcript: `--- Page 3 ---
Page ID: P3
---
Third page
`,
			want: []Page{{ID: "P3", Index: 2, Text: "Third page"}},
		},
		{
			name:       "CRLF line endings",
			transcript: "--- Page 1 ---\r\nPage ID: P1\r\n---\r\nline one\r\nline two\r\n",
			want:       []Page{{ID: "P1", Index: 0, Text: "line one\nline two"}},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fake, server := newFakeServer(t, "json")
			fake.onTool = func(name string, args map[string]any) toolReply {
				return toolReply{Structured: map[string]any{
					"success":    true,
					"transcript": test.transcript,
				}}
			}
			client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

			pages, err := client.GetNotebookTranscript(context.Background(), "1")
			if err != nil {
				t.Fatalf("GetNotebookTranscript() error = %v", err)
			}
			if !reflect.DeepEqual(pages, test.want) {
				t.Errorf("pages = %#v, want %#v", pages, test.want)
			}
		})
	}
}

func TestParseTranscriptPageDate(t *testing.T) {
	const transcript = `--- Page 1 ---
Page ID: P1
Page Date (Inferred): 2026-01-15
---
first
--- Page 2 ---
Page ID: P2
---
second
--- Page 3 ---
Page ID: P3
Page Date (Inferred): not-a-date
---
third
`
	pages := parseTranscript(transcript)
	if len(pages) != 3 {
		t.Fatalf("pages = %d, want 3", len(pages))
	}
	if pages[0].Date != "2026-01-15" {
		t.Errorf("page 1 date = %q, want 2026-01-15", pages[0].Date)
	}
	if pages[1].Date != "" {
		t.Errorf("page 2 date = %q, want empty", pages[1].Date)
	}
	if pages[2].Date != "" {
		t.Errorf("page 3 date = %q, want empty for an invalid date", pages[2].Date)
	}
}

func TestGetNotebookTranscriptErrorMapsExpiredCursor(t *testing.T) {
	fake, server := newFakeServer(t, "json")
	fake.onTool = func(name string, args map[string]any) toolReply {
		return toolReply{Structured: map[string]any{
			"success":   false,
			"errorCode": "410",
			"errorMsg":  "Sync token expired",
		}}
	}
	client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

	_, err := client.GetNotebookTranscript(context.Background(), "1")
	if err == nil {
		t.Fatal("GetNotebookTranscript() error = nil, want error")
	}
	if !errors.Is(err, ErrCursorExpired) {
		t.Errorf("error = %v, want ErrCursorExpired", err)
	}
}
