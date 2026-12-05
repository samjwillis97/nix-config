package opc

import (
	"context"
	"errors"
	"testing"
)

func TestFindNotebookMatchesExactName(t *testing.T) {
	fake, server := newFakeServer(t, "json")
	var gotArgs map[string]any
	fake.onTool = func(name string, args map[string]any) toolReply {
		if name != "list_notebooks" {
			t.Errorf("tool name = %q, want list_notebooks", name)
		}
		gotArgs = args
		return toolReply{Structured: map[string]any{"success": true, "notebooks": []any{
			map[string]any{"fileId": "1", "fileName": "OLD_DAILY.note"},
			map[string]any{"fileId": "783558534297027482", "fileName": "DAILY.note"},
		}}}
	}
	client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

	note, err := client.FindNotebook(context.Background(), "DAILY.note")
	if err != nil {
		t.Fatalf("FindNotebook() error = %v", err)
	}
	if note.FileID != "783558534297027482" {
		t.Errorf("FileID = %q, want the exact-name notebook, not the loose match", note.FileID)
	}
	if gotArgs["name_filter"] != "DAILY.note" {
		t.Errorf("name_filter = %v", gotArgs["name_filter"])
	}

	_, err = client.FindNotebook(context.Background(), "WORK.note")
	if !errors.Is(err, ErrNotFound) {
		t.Errorf("missing notebook error = %v, want ErrNotFound", err)
	}
}

func TestNotebookNamesMapsFileIDsToNames(t *testing.T) {
	fake, server := newFakeServer(t, "json")
	var gotArgs map[string]any
	fake.onTool = func(_ string, args map[string]any) toolReply {
		gotArgs = args
		return toolReply{Structured: map[string]any{"success": true, "notebooks": []any{
			map[string]any{"fileId": "783558534297027482", "fileName": "DAILY.note"},
			map[string]any{"fileId": 42, "fileName": "WORK.note"},
		}}}
	}
	client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

	names, err := client.NotebookNames(context.Background())
	if err != nil {
		t.Fatalf("NotebookNames() error = %v", err)
	}
	if names["783558534297027482"] != "DAILY.note" || names["42"] != "WORK.note" || len(names) != 2 {
		t.Errorf("names = %v", names)
	}
	if _, filtered := gotArgs["name_filter"]; filtered {
		t.Errorf("name_filter was sent when listing every notebook: %v", gotArgs)
	}
}
