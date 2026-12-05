package opc

import (
	"context"
	"encoding/json"
	"fmt"
)

// FindNotebook returns the active notebook whose file name is exactly
// fileName, or ErrNotFound. It uses the list_notebooks tool, which matches
// name_filter loosely, so the exact name is checked here.
func (c *Client) FindNotebook(ctx context.Context, fileName string) (Note, error) {
	result, err := c.callTool(ctx, "list_notebooks", map[string]any{
		"name_filter": fileName,
		"limit":       50,
	})
	if err != nil {
		return Note{}, err
	}
	if err := c.toolError("list_notebooks", result); err != nil {
		return Note{}, err
	}
	raw, err := toolResultPayload("list_notebooks", result)
	if err != nil {
		return Note{}, err
	}
	var payload struct {
		Notebooks []struct {
			FileID   flexString `json:"fileId"`
			FileName string     `json:"fileName"`
		} `json:"notebooks"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return Note{}, fmt.Errorf("opc: list_notebooks: invalid result: %w", err)
	}
	for _, nb := range payload.Notebooks {
		if nb.FileName == fileName {
			return Note{FileID: string(nb.FileID), Path: nb.FileName}, nil
		}
	}
	return Note{}, fmt.Errorf("%w: notebook %s", ErrNotFound, fileName)
}
