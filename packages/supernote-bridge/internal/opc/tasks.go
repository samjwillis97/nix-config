package opc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
)

// Task is one Supernote To-Do task.
type Task struct {
	ID            string
	GroupID       string
	Title         string
	Detail        string
	Status        string // "needsAction" or "completed", as the server reports it
	DueTime       int64  // epoch milliseconds, 0 when absent
	CompletedTime int64  // epoch milliseconds, 0 when absent
	UpdateTime    int64  // epoch milliseconds, 0 when absent
	LinkFileID    string
	LinkFilePath  string
	LinkPageID    string
	LinkPage      int // 1-based page number, 0 when no link
}

// TaskGroup is one Supernote To-Do task group.
type TaskGroup struct {
	ID    string
	Title string
}

// NewTask describes a Supernote To-Do task to create.
type NewTask struct {
	Title          string
	Detail         string
	GroupID        string
	Importance     string // "high" or "normal"
	Reason         string
	DueTime        int64 // epoch milliseconds, 0 for none
	LinkedFileID   string
	LinkedFilePath string
	LinkedPageID   string
	LinkedPage     int // 1-based page number
}

// TaskUpdate describes a partial task update. Only non-nil fields are sent.
// GroupID is deliberately absent: the bridge must never change the group of an
// existing task, because the owner may have moved it by hand.
type TaskUpdate struct {
	ID               string
	Reason           string
	Title            *string
	Detail           *string
	Status           *string
	DueTime          *int64
	LinkedFileID     *string
	LinkedFilePath   *string
	LinkedPageID     *string
	LinkedPageNumber *int
}

type taskPayload struct {
	TaskID        flexString       `json:"task_id"`
	GroupID       flexString       `json:"group_id"`
	Title         string           `json:"title"`
	Detail        string           `json:"detail"`
	Status        string           `json:"status"`
	DueTime       int64            `json:"due_time"`
	CompletedTime int64            `json:"completed_time"`
	UpdateTime    int64            `json:"update_time"`
	Link          *taskLinkPayload `json:"link"`
}

type taskGroupPayload struct {
	GroupID flexString `json:"group_id"`
	Title   string     `json:"title"`
}

type taskLinkPayload struct {
	FileID   flexString `json:"fileId"`
	FilePath string     `json:"filePath"`
	PageID   flexString `json:"pageId"`
	Page     int        `json:"page"`
}

func (p taskPayload) task() Task {
	task := Task{
		ID:            string(p.TaskID),
		GroupID:       string(p.GroupID),
		Title:         p.Title,
		Detail:        p.Detail,
		Status:        p.Status,
		DueTime:       p.DueTime,
		CompletedTime: p.CompletedTime,
		UpdateTime:    p.UpdateTime,
	}
	if p.Link != nil {
		task.LinkFileID = string(p.Link.FileID)
		task.LinkFilePath = p.Link.FilePath
		task.LinkPageID = string(p.Link.PageID)
		task.LinkPage = p.Link.Page
	}
	return task
}

// ListTasks returns the user's Supernote To-Do tasks and task groups. Completed
// tasks are included only when includeCompleted is true.
func (c *Client) ListTasks(ctx context.Context, includeCompleted bool) ([]Task, []TaskGroup, error) {
	result, err := c.callTool(ctx, "list_tasks", map[string]any{
		"include_completed": includeCompleted,
	})
	if err != nil {
		return nil, nil, err
	}
	if err := c.toolError("list_tasks", result); err != nil {
		return nil, nil, err
	}

	raw, err := toolResultPayload("list_tasks", result)
	if err != nil {
		return nil, nil, err
	}
	var payload struct {
		Groups []taskGroupPayload `json:"groups"`
		Tasks  []taskPayload      `json:"tasks"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, nil, fmt.Errorf("opc: list_tasks: invalid result: %w", err)
	}

	var tasks []Task
	for _, task := range payload.Tasks {
		tasks = append(tasks, task.task())
	}
	var groups []TaskGroup
	for _, group := range payload.Groups {
		groups = append(groups, TaskGroup{ID: string(group.GroupID), Title: group.Title})
	}
	return tasks, groups, nil
}

// CreateTask creates a Supernote To-Do task and returns it as the server
// stored it.
func (c *Client) CreateTask(ctx context.Context, t NewTask) (Task, error) {
	args := map[string]any{"title": t.Title}
	if t.Detail != "" {
		args["detail"] = t.Detail
	}
	if t.DueTime != 0 {
		args["due_time"] = t.DueTime
	}
	if t.Importance != "" {
		args["importance"] = t.Importance
	}
	if t.GroupID != "" {
		args["group_id"] = t.GroupID
	}
	if t.LinkedFileID != "" {
		args["linked_file_id"] = t.LinkedFileID
		if t.LinkedFilePath != "" {
			args["linked_file_path"] = t.LinkedFilePath
		}
		if t.LinkedPageID != "" {
			args["linked_page_id"] = t.LinkedPageID
		}
		if t.LinkedPage > 0 {
			args["linked_page_number"] = t.LinkedPage
		}
	}
	if t.Reason != "" {
		args["reason"] = t.Reason
	}

	result, err := c.callTool(ctx, "create_task", args)
	if err != nil {
		return Task{}, err
	}
	if err := c.toolError("create_task", result); err != nil {
		return Task{}, err
	}

	raw, err := toolResultPayload("create_task", result)
	if err != nil {
		return Task{}, err
	}
	var payload struct {
		Task *taskPayload `json:"task"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return Task{}, fmt.Errorf("opc: create_task: invalid result: %w", err)
	}
	if payload.Task == nil {
		return Task{}, errors.New("opc: create_task: missing task")
	}
	return payload.Task.task(), nil
}

// UpdateTask partially updates a Supernote To-Do task. Only the fields set in
// u are sent; a DueTime of 0 clears the due time.
func (c *Client) UpdateTask(ctx context.Context, u TaskUpdate) error {
	args := map[string]any{"task_id": u.ID}
	if u.Title != nil {
		args["title"] = *u.Title
	}
	if u.Detail != nil {
		args["detail"] = *u.Detail
	}
	if u.Status != nil {
		args["status"] = *u.Status
	}
	if u.DueTime != nil {
		args["due_time"] = *u.DueTime
	}
	if u.LinkedFileID != nil {
		args["linked_file_id"] = *u.LinkedFileID
	}
	if u.LinkedFilePath != nil {
		args["linked_file_path"] = *u.LinkedFilePath
	}
	if u.LinkedPageID != nil {
		args["linked_page_id"] = *u.LinkedPageID
	}
	if u.LinkedPageNumber != nil {
		args["linked_page_number"] = *u.LinkedPageNumber
	}
	if u.Reason != "" {
		args["reason"] = u.Reason
	}

	result, err := c.callTool(ctx, "update_task", args)
	if err != nil {
		return err
	}
	return c.toolError("update_task", result)
}
