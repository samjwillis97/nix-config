package pipeline

import (
	"context"
	"errors"
	"fmt"
)

// BaselineResult counts what Baseline did to one notebook.
type BaselineResult struct {
	Marked  int // pages whose current text was recorded as already handled
	Kept    int // trailing pages deliberately left to be processed next
	Skipped int // pages that already had a stored hash, or are blank
}

// Baseline records the current text of every page of a notebook as already
// handled, without calling the model or writing anything to OPC or Fastmail,
// so that only pages written or edited afterwards produce tasks and events.
// A page that already has a stored hash keeps it. The last keepLast non-blank
// pages are left untouched so they are processed on the next change.
func (p *Pipeline) Baseline(ctx context.Context, fileID string, keepLast int) (BaselineResult, error) {
	var result BaselineResult
	if p == nil || p.opc == nil || p.store == nil {
		return result, errors.New("pipeline: OPC client and state store are required")
	}
	pages, err := p.opc.GetNotebookTranscript(ctx, fileID)
	if err != nil {
		return result, fmt.Errorf("pipeline: fetch transcript for %q: %w", fileID, err)
	}

	nonBlank := 0
	for _, page := range pages {
		if textHash(page.Text) != "" {
			nonBlank++
		}
	}
	cutoff := nonBlank - keepLast // pages with ordinal >= cutoff are kept
	ordinal := 0
	for _, page := range pages {
		hash := textHash(page.Text)
		if hash == "" {
			result.Skipped++
			continue
		}
		position := ordinal
		ordinal++
		if position >= cutoff {
			result.Kept++
			continue
		}
		pageID := pageIdentity(page)
		if _, ok, err := p.store.PageHash(ctx, fileID, pageID); err != nil {
			return result, err
		} else if ok {
			result.Skipped++
			continue
		}
		if err := p.store.SetPageHash(ctx, fileID, pageID, hash); err != nil {
			return result, err
		}
		if err := p.store.SetPageText(ctx, fileID, pageID, page.Text); err != nil {
			return result, err
		}
		result.Marked++
	}
	return result, nil
}
