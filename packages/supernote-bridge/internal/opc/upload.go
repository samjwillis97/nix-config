package opc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	pathpkg "path"
)

var (
	// ErrNotFound is returned when a file does not exist at the requested path.
	ErrNotFound = errors.New("opc: file not found")
	// ErrAlreadyExists is returned by UploadNote when the target file exists.
	ErrAlreadyExists = errors.New("opc: file already exists")
)

// Note identifies a file in Supernote cloud storage.
type Note struct {
	FileID string
	Path   string
}

type filePayload struct {
	FileID   flexString `json:"file_id"`
	Path     string     `json:"path"`
	IsFolder bool       `json:"is_folder"`
}

// UploadNote creates an editable .note notebook from markdown in dir with the
// given file name and title. It returns ErrAlreadyExists when the file already
// exists.
func (c *Client) UploadNote(ctx context.Context, dir, fileName, title, markdown, reason string) (Note, error) {
	args := map[string]any{
		"content":        markdown,
		"directory_path": dir,
		"file_name":      fileName,
		"format":         "note",
		"overwrite":      false,
	}
	if title != "" {
		args["title"] = title
	}
	if reason != "" {
		args["reason"] = reason
	}

	result, err := c.callTool(ctx, "upload_document", args)
	if err != nil {
		return Note{}, err
	}
	if err, details := c.toolFailure("upload_document", result); err != nil {
		if details.code == "409" ||
			errorTextContains(details.message, "already exists") ||
			errorTextContains(err.Error(), "already exists") {
			return Note{}, fmt.Errorf("%w: %s", ErrAlreadyExists, err)
		}
		return Note{}, err
	}

	raw, err := toolResultPayload("upload_document", result)
	if err != nil {
		return Note{}, err
	}
	var payload struct {
		File *filePayload `json:"file"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return Note{}, fmt.Errorf("opc: upload_document: invalid result: %w", err)
	}
	if payload.File == nil {
		return Note{}, errors.New("opc: upload_document: missing file")
	}
	return Note{FileID: string(payload.File.FileID), Path: payload.File.Path}, nil
}

// AppendPages appends Markdown-rendered pages to the .note notebook with the
// given file ID. Put <!-- pagebreak --> on its own line to start a new page.
func (c *Client) AppendPages(ctx context.Context, fileID, markdown, reason string) error {
	args := map[string]any{
		"content": markdown,
		"file_id": fileID,
	}
	if reason != "" {
		args["reason"] = reason
	}

	result, err := c.callTool(ctx, "append_notebook_pages", args)
	if err != nil {
		return err
	}
	return c.toolError("append_notebook_pages", result)
}

// FindFile returns the file with exactly this path, or ErrNotFound.
func (c *Client) FindFile(ctx context.Context, path string) (Note, error) {
	result, err := c.callTool(ctx, "list_files", map[string]any{
		"path": pathpkg.Dir(path),
	})
	if err != nil {
		return Note{}, err
	}
	if err, details := c.toolFailure("list_files", result); err != nil {
		if details.code == "404" ||
			errorTextContains(details.message, "not found", "does not exist") ||
			errorTextContains(err.Error(), "not found", "does not exist") {
			return Note{}, fmt.Errorf("%w: %s", ErrNotFound, path)
		}
		return Note{}, err
	}

	raw, err := toolResultPayload("list_files", result)
	if err != nil {
		return Note{}, err
	}
	var payload struct {
		Items []filePayload `json:"items"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return Note{}, fmt.Errorf("opc: list_files: invalid result: %w", err)
	}
	for _, item := range payload.Items {
		if !item.IsFolder && item.Path == path {
			return Note{FileID: string(item.FileID), Path: item.Path}, nil
		}
	}
	return Note{}, fmt.Errorf("%w: %s", ErrNotFound, path)
}
