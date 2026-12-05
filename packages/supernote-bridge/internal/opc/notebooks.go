package opc

import (
	"context"
	"encoding/json"
	"fmt"
)

type notebookEntry struct {
	FileID   flexString `json:"fileId"`
	FileName string     `json:"fileName"`
}

// listNotebooks calls list_notebooks. nameFilter is matched loosely by the
// server; an empty filter lists every active notebook.
func (c *Client) listNotebooks(ctx context.Context, nameFilter string) ([]notebookEntry, error) {
	args := map[string]any{"limit": 200}
	if nameFilter != "" {
		args["name_filter"] = nameFilter
	}
	result, err := c.callTool(ctx, "list_notebooks", args)
	if err != nil {
		return nil, err
	}
	if err := c.toolError("list_notebooks", result); err != nil {
		return nil, err
	}
	raw, err := toolResultPayload("list_notebooks", result)
	if err != nil {
		return nil, err
	}
	var payload struct {
		Notebooks []notebookEntry `json:"notebooks"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, fmt.Errorf("opc: list_notebooks: invalid result: %w", err)
	}
	return payload.Notebooks, nil
}

// FindNotebook returns the active notebook whose file name is exactly
// fileName, or ErrNotFound. It uses the list_notebooks tool, which matches
// name_filter loosely, so the exact name is checked here.
func (c *Client) FindNotebook(ctx context.Context, fileName string) (Note, error) {
	notebooks, err := c.listNotebooks(ctx, fileName)
	if err != nil {
		return Note{}, err
	}
	for _, nb := range notebooks {
		if nb.FileName == fileName {
			return Note{FileID: string(nb.FileID), Path: nb.FileName}, nil
		}
	}
	return Note{}, fmt.Errorf("%w: notebook %s", ErrNotFound, fileName)
}

// NotebookNames returns the file name of every active notebook, keyed by file
// ID.
func (c *Client) NotebookNames(ctx context.Context) (map[string]string, error) {
	notebooks, err := c.listNotebooks(ctx, "")
	if err != nil {
		return nil, err
	}
	names := make(map[string]string, len(notebooks))
	for _, nb := range notebooks {
		names[string(nb.FileID)] = nb.FileName
	}
	return names, nil
}
