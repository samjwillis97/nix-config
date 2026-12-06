package opc

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
)

func TestUploadNote(t *testing.T) {
	const markdown = "# Outbox\n\n- [ ] write tests\n"

	tests := []struct {
		name     string
		dir      string
		fileName string
		title    string
		reason   string
		reply    toolReply
		want     Note
		wantArgs map[string]any
	}{
		{
			name:     "all fields",
			dir:      "/Note",
			fileName: "Outbox.note",
			title:    "Outbox",
			reason:   "bridge outbox",
			reply: toolReply{Structured: map[string]any{
				"success": true,
				"file": map[string]any{
					"file_id":   "783288997639094336",
					"parent_id": "0",
					"name":      "Outbox.note",
					"path":      "/Note/Outbox.note",
					"is_folder": false,
					"size":      1234,
					"md5":       "0123456789abcdef0123456789abcdef",
				},
				"format":     "note",
				"media_type": "application/x-supernote-note",
			}},
			want: Note{FileID: "783288997639094336", Path: "/Note/Outbox.note"},
			wantArgs: map[string]any{
				"content":        markdown,
				"directory_path": "/Note",
				"file_name":      "Outbox.note",
				"format":         "note",
				"overwrite":      false,
				"title":          "Outbox",
				"reason":         "bridge outbox",
			},
		},
		{
			name:     "minimal omits title and reason",
			dir:      "/INBOX",
			fileName: "Outbox.note",
			reply: toolReply{Structured: map[string]any{
				"success": true,
				"file": map[string]any{
					"file_id":   "42",
					"path":      "/INBOX/Outbox.note",
					"is_folder": false,
				},
			}},
			want: Note{FileID: "42", Path: "/INBOX/Outbox.note"},
			wantArgs: map[string]any{
				"content":        markdown,
				"directory_path": "/INBOX",
				"file_name":      "Outbox.note",
				"format":         "note",
				"overwrite":      false,
			},
		},
		{
			name:     "text fallback",
			dir:      "/INBOX",
			fileName: "Outbox.note",
			reply: toolReply{
				Text: `{"success":true,"file":{"file_id":"7","path":"/INBOX/Outbox.note","is_folder":false}}`,
			},
			want: Note{FileID: "7", Path: "/INBOX/Outbox.note"},
			wantArgs: map[string]any{
				"content":        markdown,
				"directory_path": "/INBOX",
				"file_name":      "Outbox.note",
				"format":         "note",
				"overwrite":      false,
			},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fake, server := newFakeServer(t, "json")
			fake.onTool = func(name string, args map[string]any) toolReply {
				if name != "upload_document" {
					t.Errorf("tool name = %q, want upload_document", name)
				}
				return test.reply
			}
			client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

			note, err := client.UploadNote(context.Background(), test.dir, test.fileName, test.title, markdown, test.reason)
			if err != nil {
				t.Fatalf("UploadNote() error = %v", err)
			}
			if note != test.want {
				t.Errorf("note = %#v, want %#v", note, test.want)
			}
			_, calls, _, _ := fake.snapshot()
			if len(calls) != 1 {
				t.Fatalf("tool calls = %d, want 1", len(calls))
			}
			if !reflect.DeepEqual(calls[0].Arguments, test.wantArgs) {
				t.Errorf("arguments = %#v, want %#v", calls[0].Arguments, test.wantArgs)
			}
		})
	}
}

func TestUploadNoteErrors(t *testing.T) {
	tests := []struct {
		name          string
		reply         toolReply
		wantExists    bool
		wantSubstring string
	}{
		{
			name: "structured conflict",
			reply: toolReply{Structured: map[string]any{
				"success":   false,
				"errorCode": "409",
				"errorMsg":  "File already exists: /Note/Outbox.note",
			}},
			wantExists: true,
		},
		{
			name:       "isError conflict text",
			reply:      toolReply{Text: "File already exists: /Note/Outbox.note", IsError: true},
			wantExists: true,
		},
		{
			name:          "generic isError",
			reply:         toolReply{Text: "disk full", IsError: true},
			wantSubstring: "disk full",
		},
		{
			name: "success without file",
			reply: toolReply{Structured: map[string]any{
				"success": true,
			}},
			wantSubstring: "missing file",
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fake, server := newFakeServer(t, "json")
			fake.onTool = func(name string, args map[string]any) toolReply {
				return test.reply
			}
			client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

			_, err := client.UploadNote(context.Background(), "/Note", "Outbox.note", "Outbox", "body", "")
			if err == nil {
				t.Fatal("UploadNote() error = nil, want error")
			}
			if got := errors.Is(err, ErrAlreadyExists); got != test.wantExists {
				t.Errorf("errors.Is(err, ErrAlreadyExists) = %v, want %v (err = %v)", got, test.wantExists, err)
			}
			if test.wantSubstring != "" && !strings.Contains(err.Error(), test.wantSubstring) {
				t.Errorf("error = %q, want substring %q", err, test.wantSubstring)
			}
			if strings.Contains(err.Error(), testAPIKey) {
				t.Errorf("error leaked API key: %v", err)
			}
		})
	}

	t.Run("API key is redacted", func(t *testing.T) {
		fake, server := newFakeServer(t, "json")
		fake.onTool = func(name string, args map[string]any) toolReply {
			return toolReply{Structured: map[string]any{
				"success":   false,
				"errorCode": "400",
				"errorMsg":  "invalid key " + testAPIKey,
			}}
		}
		client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

		_, err := client.UploadNote(context.Background(), "/Note", "Outbox.note", "Outbox", "body", "")
		if err == nil {
			t.Fatal("UploadNote() error = nil, want error")
		}
		if strings.Contains(err.Error(), testAPIKey) {
			t.Errorf("error leaked API key: %v", err)
		}
		if !strings.Contains(err.Error(), "[REDACTED]") {
			t.Errorf("error = %q, want redacted key", err)
		}
	})
}

func TestAppendPages(t *testing.T) {
	const markdown = "First page\n<!-- pagebreak -->\nSecond page"

	tests := []struct {
		name     string
		reason   string
		wantArgs map[string]any
	}{
		{
			name:   "with reason",
			reason: "outbox append",
			wantArgs: map[string]any{
				"content": markdown,
				"file_id": "783288997639094336",
				"reason":  "outbox append",
			},
		},
		{
			name: "without reason",
			wantArgs: map[string]any{
				"content": markdown,
				"file_id": "783288997639094336",
			},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fake, server := newFakeServer(t, "json")
			fake.onTool = func(name string, args map[string]any) toolReply {
				if name != "append_notebook_pages" {
					t.Errorf("tool name = %q, want append_notebook_pages", name)
				}
				return toolReply{Structured: map[string]any{
					"success":     true,
					"pages_added": 2,
					"total_pages": 5,
				}}
			}
			client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

			if err := client.AppendPages(context.Background(), "783288997639094336", markdown, test.reason); err != nil {
				t.Fatalf("AppendPages() error = %v", err)
			}
			_, calls, _, _ := fake.snapshot()
			if len(calls) != 1 {
				t.Fatalf("tool calls = %d, want 1", len(calls))
			}
			if !reflect.DeepEqual(calls[0].Arguments, test.wantArgs) {
				t.Errorf("arguments = %#v, want %#v", calls[0].Arguments, test.wantArgs)
			}
		})
	}

	t.Run("isError", func(t *testing.T) {
		fake, server := newFakeServer(t, "json")
		fake.onTool = func(name string, args map[string]any) toolReply {
			return toolReply{Text: "notebook is locked", IsError: true}
		}
		client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

		err := client.AppendPages(context.Background(), "1", "body", "")
		if err == nil {
			t.Fatal("AppendPages() error = nil, want error")
		}
		if !strings.Contains(err.Error(), "notebook is locked") {
			t.Errorf("error = %q, want server message", err)
		}
	})
}

func TestFindFile(t *testing.T) {
	items := []any{
		map[string]any{
			"file_id":   "1",
			"name":      "Other.note",
			"path":      "/Note/Other.note",
			"is_folder": false,
		},
		map[string]any{
			"file_id":   "2",
			"name":      "Outbox.note",
			"path":      "/Note/Outbox.note",
			"is_folder": false,
		},
		map[string]any{
			"file_id":   "3",
			"name":      "Outbox.note",
			"path":      "/Note/Outbox.note",
			"is_folder": true,
		},
	}

	tests := []struct {
		name       string
		path       string
		reply      toolReply
		want       Note
		wantArgs   map[string]any
		wantNotFnd bool
	}{
		{
			name:     "nested path",
			path:     "/Note/Outbox.note",
			reply:    toolReply{Structured: map[string]any{"success": true, "path": "/Note", "items": items}},
			want:     Note{FileID: "2", Path: "/Note/Outbox.note"},
			wantArgs: map[string]any{"path": "/Note", "recursive": false},
		},
		{
			name:     "root path",
			path:     "/Outbox.note",
			reply:    toolReply{Structured: map[string]any{"success": true, "path": "/", "items": []any{map[string]any{"file_id": "9", "name": "Outbox.note", "path": "/Outbox.note", "is_folder": false}}}},
			want:     Note{FileID: "9", Path: "/Outbox.note"},
			wantArgs: map[string]any{"path": "/", "recursive": false},
		},
		{
			name:       "missing file",
			path:       "/Note/Missing.note",
			reply:      toolReply{Structured: map[string]any{"success": true, "path": "/Note", "items": items}},
			wantArgs:   map[string]any{"path": "/Note", "recursive": false},
			wantNotFnd: true,
		},
		{
			name:       "folder is not a file",
			path:       "/Note/OnlyFolder",
			reply:      toolReply{Structured: map[string]any{"success": true, "path": "/Note", "items": []any{map[string]any{"file_id": "3", "name": "OnlyFolder", "path": "/Note/OnlyFolder", "is_folder": true}}}},
			wantArgs:   map[string]any{"path": "/Note", "recursive": false},
			wantNotFnd: true,
		},
		{
			name: "list_files not found",
			path: "/Missing/Outbox.note",
			reply: toolReply{Structured: map[string]any{
				"success":   false,
				"errorCode": "404",
				"errorMsg":  "The path does not exist!",
			}},
			wantArgs:   map[string]any{"path": "/Missing", "recursive": false},
			wantNotFnd: true,
		},
		{
			name: "list_files generic error",
			path: "/Note/Outbox.note",
			reply: toolReply{Structured: map[string]any{
				"success":   false,
				"errorCode": "500",
				"errorMsg":  "database unavailable",
			}},
			wantArgs: map[string]any{"path": "/Note", "recursive": false},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fake, server := newFakeServer(t, "json")
			fake.onTool = func(name string, args map[string]any) toolReply {
				if name != "list_files" {
					t.Errorf("tool name = %q, want list_files", name)
				}
				return test.reply
			}
			client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

			note, err := client.FindFile(context.Background(), test.path)
			if test.wantNotFnd {
				if err == nil {
					t.Fatalf("FindFile() = %#v, want ErrNotFound", note)
				}
				if !errors.Is(err, ErrNotFound) {
					t.Errorf("error = %v, want ErrNotFound", err)
				}
			} else if test.reply.IsError || (test.reply.Structured != nil && test.reply.Structured.(map[string]any)["success"] == false) {
				if err == nil {
					t.Fatal("FindFile() error = nil, want error")
				}
				if errors.Is(err, ErrNotFound) {
					t.Errorf("error = %v, did not want ErrNotFound", err)
				}
			} else {
				if err != nil {
					t.Fatalf("FindFile() error = %v", err)
				}
				if note != test.want {
					t.Errorf("note = %#v, want %#v", note, test.want)
				}
			}

			_, calls, _, _ := fake.snapshot()
			if len(calls) != 1 {
				t.Fatalf("tool calls = %d, want 1", len(calls))
			}
			if !reflect.DeepEqual(calls[0].Arguments, test.wantArgs) {
				t.Errorf("arguments = %#v, want %#v", calls[0].Arguments, test.wantArgs)
			}
		})
	}
}

func TestFindAnyFileFindsDocument(t *testing.T) {
	fake, server := newFakeServer(t, "json")
	fake.onTool = func(name string, args map[string]any) toolReply {
		if name != "list_files" {
			t.Errorf("tool name = %q, want list_files", name)
		}
		if args["path"] != "/DOCUMENT/Document" {
			t.Errorf("path = %v, want /DOCUMENT/Document", args["path"])
		}
		return toolReply{Structured: map[string]any{
			"success": true,
			"path":    "/DOCUMENT/Document",
			"items": []any{
				map[string]any{
					"file_id":   "77",
					"path":      "/DOCUMENT/Document/Book.pdf",
					"is_folder": false,
				},
			},
		}}
	}
	client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

	file, err := client.FindAnyFile(context.Background(), "/DOCUMENT/Document/Book.pdf")
	if err != nil {
		t.Fatalf("FindAnyFile() error = %v", err)
	}
	if file != (Note{FileID: "77", Path: "/DOCUMENT/Document/Book.pdf"}) {
		t.Fatalf("FindAnyFile() = %#v", file)
	}
}

func TestListFilesRecursiveReturnsOnlyNotes(t *testing.T) {
	fake, server := newFakeServer(t, "json")
	fake.onTool = func(name string, args map[string]any) toolReply {
		if name != "list_files" {
			t.Errorf("tool name = %q, want list_files", name)
		}
		return toolReply{Structured: map[string]any{
			"success": true,
			"path":    "/NOTE",
			"items": []any{
				map[string]any{"file_id": "1", "path": "/NOTE/Note/DAILY.note", "is_folder": false},
				map[string]any{"file_id": "2", "path": "/NOTE/Note/Projects/WORK.note", "is_folder": false},
				map[string]any{"file_id": "3", "path": "/NOTE/Note/Archive", "is_folder": true},
				map[string]any{"file_id": "4", "path": "/NOTE/Note/README.pdf", "is_folder": false},
			},
		}}
	}
	client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

	notes, err := client.ListFiles(context.Background(), "/NOTE", true)
	if err != nil {
		t.Fatalf("ListFiles() error = %v", err)
	}
	want := []Note{
		{FileID: "1", Path: "/NOTE/Note/DAILY.note"},
		{FileID: "2", Path: "/NOTE/Note/Projects/WORK.note"},
	}
	if !reflect.DeepEqual(notes, want) {
		t.Errorf("notes = %#v, want %#v", notes, want)
	}
	_, calls, _, _ := fake.snapshot()
	if len(calls) != 1 {
		t.Fatalf("tool calls = %d, want 1", len(calls))
	}
	wantArgs := map[string]any{"path": "/NOTE", "recursive": true}
	if !reflect.DeepEqual(calls[0].Arguments, wantArgs) {
		t.Errorf("arguments = %#v, want %#v", calls[0].Arguments, wantArgs)
	}
}
