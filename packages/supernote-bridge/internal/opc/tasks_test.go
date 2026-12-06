package opc

import (
	"context"
	"reflect"
	"strings"
	"testing"
)

func TestListTasks(t *testing.T) {
	fake, server := newFakeServer(t, "json")
	fake.onTool = func(name string, args map[string]any) toolReply {
		if name != "list_tasks" {
			t.Errorf("tool name = %q, want list_tasks", name)
		}
		return toolReply{Structured: map[string]any{
			"success": true,
			"groups": []any{
				map[string]any{"group_id": "group-1", "title": "Work"},
			},
			"tasks": []any{
				map[string]any{
					"task_id":        "task-1",
					"group_id":       "group-1",
					"title":          "Write report",
					"detail":         "Use the Q4 numbers",
					"status":         "needsAction",
					"due_time":       int64(1796273970428),
					"completed_time": int64(0),
					"update_time":    int64(1796273970999),
					"link": map[string]any{
						"appName":   "note",
						"filePath":  "/storage/emulated/0/Note/DAILY.note",
						"page":      4,
						"fileId":    "F20260917085247515782PrWpbyI9duHM",
						"pageId":    "P20260917144428357350pPogNpETG67r",
						"taskTitle": nil,
					},
				},
				map[string]any{
					"task_id":        "task-2",
					"group_id":       nil,
					"title":          "No link",
					"detail":         nil,
					"status":         "completed",
					"due_time":       int64(0),
					"completed_time": int64(1796273970428),
					"update_time":    int64(1796273970428),
					"link":           nil,
				},
			},
		}}
	}
	client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

	tasks, groups, err := client.ListTasks(context.Background(), true)
	if err != nil {
		t.Fatalf("ListTasks() error = %v", err)
	}
	want := []Task{
		{
			ID:            "task-1",
			GroupID:       "group-1",
			Title:         "Write report",
			Detail:        "Use the Q4 numbers",
			Status:        "needsAction",
			DueTime:       1796273970428,
			CompletedTime: 0,
			UpdateTime:    1796273970999,
			LinkFileID:    "F20260917085247515782PrWpbyI9duHM",
			LinkFilePath:  "/storage/emulated/0/Note/DAILY.note",
			LinkPageID:    "P20260917144428357350pPogNpETG67r",
			LinkPage:      4,
		},
		{
			ID:            "task-2",
			Title:         "No link",
			Status:        "completed",
			CompletedTime: 1796273970428,
			UpdateTime:    1796273970428,
		},
	}
	if !reflect.DeepEqual(tasks, want) {
		t.Errorf("tasks = %#v, want %#v", tasks, want)
	}
	wantGroups := []TaskGroup{{ID: "group-1", Title: "Work"}}
	if !reflect.DeepEqual(groups, wantGroups) {
		t.Errorf("groups = %#v, want %#v", groups, wantGroups)
	}

	_, calls, _, _ := fake.snapshot()
	if len(calls) != 1 {
		t.Fatalf("tool calls = %d, want 1", len(calls))
	}
	if wantArgs := map[string]any{"include_completed": true}; !reflect.DeepEqual(calls[0].Arguments, wantArgs) {
		t.Errorf("arguments = %#v, want %#v", calls[0].Arguments, wantArgs)
	}

	if _, _, err := client.ListTasks(context.Background(), false); err != nil {
		t.Fatalf("ListTasks(false) error = %v", err)
	}
	_, calls, _, _ = fake.snapshot()
	if len(calls) != 2 {
		t.Fatalf("tool calls = %d, want 2", len(calls))
	}
	if wantArgs := map[string]any{"include_completed": false}; !reflect.DeepEqual(calls[1].Arguments, wantArgs) {
		t.Errorf("arguments = %#v, want %#v", calls[1].Arguments, wantArgs)
	}
}

func TestListTasksStructuredPreferenceAndTextFallback(t *testing.T) {
	tests := []struct {
		name  string
		reply toolReply
		want  []Task
	}{
		{
			name: "structured content wins",
			reply: toolReply{
				Text: `{"success":true,"tasks":[{"task_id":"text","title":"Text task"}]}`,
				Structured: map[string]any{
					"success": true,
					"tasks":   []any{map[string]any{"task_id": "structured", "title": "Structured task"}},
				},
			},
			want: []Task{{ID: "structured", Title: "Structured task"}},
		},
		{
			name:  "text fallback",
			reply: toolReply{Text: `{"success":true,"tasks":[{"task_id":"text","title":"Text task","due_time":0}]}`},
			want:  []Task{{ID: "text", Title: "Text task"}},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fake, server := newFakeServer(t, "json")
			fake.onTool = func(name string, args map[string]any) toolReply {
				return test.reply
			}
			client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

			tasks, _, err := client.ListTasks(context.Background(), false)
			if err != nil {
				t.Fatalf("ListTasks() error = %v", err)
			}
			if !reflect.DeepEqual(tasks, test.want) {
				t.Errorf("tasks = %#v, want %#v", tasks, test.want)
			}
		})
	}
}

func TestCreateTask(t *testing.T) {
	tests := []struct {
		name     string
		task     NewTask
		wantArgs map[string]any
	}{
		{
			name: "all fields",
			task: NewTask{
				Title:          "Fix sink",
				Detail:         "Call the plumber",
				GroupID:        "group-1",
				Importance:     "high",
				Reason:         "from the daily note",
				DueTime:        1796273970428,
				LinkedFileID:   "F20260917085247515782PrWpbyI9duHM",
				LinkedFilePath: "/NOTE/DAILY.note",
				LinkedPageID:   "P20261205211544536786Q2b4IuIxu6ms",
				LinkedPage:     4,
			},
			wantArgs: map[string]any{
				"title":              "Fix sink",
				"detail":             "Call the plumber",
				"group_id":           "group-1",
				"importance":         "high",
				"reason":             "from the daily note",
				"due_time":           float64(1796273970428),
				"linked_file_id":     "F20260917085247515782PrWpbyI9duHM",
				"linked_file_path":   "/NOTE/DAILY.note",
				"linked_page_id":     "P20261205211544536786Q2b4IuIxu6ms",
				"linked_page_number": float64(4),
			},
		},
		{
			name:     "minimal",
			task:     NewTask{Title: "Only a title"},
			wantArgs: map[string]any{"title": "Only a title"},
		},
		{
			name: "page and path without file are not a link",
			task: NewTask{
				Title:          "No file",
				LinkedFilePath: "/NOTE/DAILY.note",
				LinkedPageID:   "P20261205211544536786Q2b4IuIxu6ms",
				LinkedPage:     2,
			},
			wantArgs: map[string]any{"title": "No file"},
		},
		{
			name:     "file without page omits page fields",
			task:     NewTask{Title: "File only", LinkedFileID: "F1"},
			wantArgs: map[string]any{"title": "File only", "linked_file_id": "F1"},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fake, server := newFakeServer(t, "json")
			fake.onTool = func(name string, args map[string]any) toolReply {
				if name != "create_task" {
					t.Errorf("tool name = %q, want create_task", name)
				}
				return toolReply{Structured: map[string]any{
					"success": true,
					"task": map[string]any{
						"task_id":        "new-task",
						"group_id":       "group-1",
						"title":          test.task.Title,
						"detail":         "stored detail",
						"status":         "needsAction",
						"due_time":       int64(0),
						"completed_time": int64(0),
						"update_time":    int64(1796273970428),
						"link":           nil,
					},
				}}
			}
			client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

			task, err := client.CreateTask(context.Background(), test.task)
			if err != nil {
				t.Fatalf("CreateTask() error = %v", err)
			}
			want := Task{
				ID:         "new-task",
				GroupID:    "group-1",
				Title:      test.task.Title,
				Detail:     "stored detail",
				Status:     "needsAction",
				UpdateTime: 1796273970428,
			}
			if !reflect.DeepEqual(task, want) {
				t.Errorf("task = %#v, want %#v", task, want)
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

func TestUpdateTaskSendsOnlySetFields(t *testing.T) {
	title := "New title"
	detail := "New detail"
	status := "completed"
	zero := int64(0)
	due := int64(1796273970428)
	fileID := "F20260917085247515782PrWpbyI9duHM"
	filePath := "/NOTE/DAILY.note"
	pageID := "P20261205211544536786Q2b4IuIxu6ms"
	pageNumber := 4

	tests := []struct {
		name     string
		update   TaskUpdate
		wantArgs map[string]any
	}{
		{
			name: "all fields including clearing due time",
			update: TaskUpdate{
				ID:      "task-1",
				Reason:  "finished",
				Title:   &title,
				Detail:  &detail,
				Status:  &status,
				DueTime: &zero,
			},
			wantArgs: map[string]any{
				"task_id":  "task-1",
				"reason":   "finished",
				"title":    "New title",
				"detail":   "New detail",
				"status":   "completed",
				"due_time": float64(0),
			},
		},
		{
			name: "backfills missing link fields",
			update: TaskUpdate{
				ID:               "task-1",
				LinkedFileID:     &fileID,
				LinkedFilePath:   &filePath,
				LinkedPageID:     &pageID,
				LinkedPageNumber: &pageNumber,
			},
			wantArgs: map[string]any{
				"task_id":            "task-1",
				"linked_file_id":     "F20260917085247515782PrWpbyI9duHM",
				"linked_file_path":   "/NOTE/DAILY.note",
				"linked_page_id":     "P20261205211544536786Q2b4IuIxu6ms",
				"linked_page_number": float64(4),
			},
		},
		{
			name:     "only the ID",
			update:   TaskUpdate{ID: "task-1"},
			wantArgs: map[string]any{"task_id": "task-1"},
		},
		{
			name:     "due time only",
			update:   TaskUpdate{ID: "task-1", DueTime: &due},
			wantArgs: map[string]any{"task_id": "task-1", "due_time": float64(1796273970428)},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fake, server := newFakeServer(t, "json")
			fake.onTool = func(name string, args map[string]any) toolReply {
				if name != "update_task" {
					t.Errorf("tool name = %q, want update_task", name)
				}
				return toolReply{Structured: map[string]any{"success": true}}
			}
			client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

			if err := client.UpdateTask(context.Background(), test.update); err != nil {
				t.Fatalf("UpdateTask() error = %v", err)
			}
			_, calls, _, _ := fake.snapshot()
			if len(calls) != 1 {
				t.Fatalf("tool calls = %d, want 1", len(calls))
			}
			if !reflect.DeepEqual(calls[0].Arguments, test.wantArgs) {
				t.Errorf("arguments = %#v, want %#v", calls[0].Arguments, test.wantArgs)
			}
			if _, ok := calls[0].Arguments["clear_link"]; ok {
				t.Errorf("clear_link was sent: %#v", calls[0].Arguments)
			}
			if _, ok := calls[0].Arguments["group_id"]; ok {
				t.Errorf("group_id was sent: %#v", calls[0].Arguments)
			}
		})
	}
}

func TestTaskToolErrors(t *testing.T) {
	t.Run("isError", func(t *testing.T) {
		fake, server := newFakeServer(t, "json")
		fake.onTool = func(name string, args map[string]any) toolReply {
			return toolReply{Text: "task service unavailable", IsError: true}
		}
		client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

		_, _, err := client.ListTasks(context.Background(), false)
		if err == nil {
			t.Fatal("ListTasks() error = nil, want error")
		}
		if !strings.Contains(err.Error(), "task service unavailable") {
			t.Errorf("error = %q, want server message", err)
		}
	})

	t.Run("missing task in create result", func(t *testing.T) {
		fake, server := newFakeServer(t, "json")
		fake.onTool = func(name string, args map[string]any) toolReply {
			return toolReply{Structured: map[string]any{"success": true}}
		}
		client := NewClient(server.URL+"/mcp", testAPIKey, server.Client())

		_, err := client.CreateTask(context.Background(), NewTask{Title: "x"})
		if err == nil {
			t.Fatal("CreateTask() error = nil, want error")
		}
		if !strings.Contains(err.Error(), "missing task") {
			t.Errorf("error = %q, want missing task", err)
		}
	})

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

		_, err := client.CreateTask(context.Background(), NewTask{Title: "x"})
		if err == nil {
			t.Fatal("CreateTask() error = nil, want error")
		}
		if strings.Contains(err.Error(), testAPIKey) {
			t.Errorf("error leaked API key: %v", err)
		}
		if !strings.Contains(err.Error(), "[REDACTED]") {
			t.Errorf("error = %q, want redacted key", err)
		}
	})
}
