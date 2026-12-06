package pipeline

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/infer"
)

// proposal is one item that was not written externally and must be appended to
// the local proposals file for review.
type proposal struct {
	ItemID      string
	Page        int
	PageID      string
	Kind        string
	Text        string
	Quote       string
	Group       string
	Confidence  float64
	Due         *time.Time
	DueHasTime  bool
	Start       time.Time
	End         time.Time
	AllDay      bool
	PayloadHash string
	HeldBack    string // why the bridge did not write the item
	Note        string // the model's own explanation of its confidence
}

func newProposal(item infer.Item, id string, page int, pageID, payloadHash string) proposal {
	return proposal{
		ItemID:      id,
		Page:        page,
		PageID:      pageID,
		Kind:        item.Kind,
		Text:        item.Text,
		Quote:       item.Quote,
		Group:       item.Group,
		Confidence:  item.Confidence,
		Note:        item.Reason,
		Due:         item.Due,
		DueHasTime:  item.DueHasTime,
		Start:       item.Start,
		End:         item.End,
		AllDay:      item.AllDay,
		PayloadHash: payloadHash,
	}
}

// proposalRecord is one JSON line in proposals.jsonl.
type proposalRecord struct {
	Timestamp    string     `json:"timestamp"`
	NotebookPath string     `json:"notebook_path"`
	Page         int        `json:"page"`
	PageID       string     `json:"page_id"`
	Kind         string     `json:"kind"`
	Text         string     `json:"text"`
	Quote        string     `json:"quote"`
	Due          *time.Time `json:"due"`
	Start        *time.Time `json:"start"`
	End          *time.Time `json:"end"`
	AllDay       bool       `json:"all_day"`
	Group        string     `json:"group"`
	Confidence   float64    `json:"confidence"`
	HeldBack     string     `json:"held_back"`
	ModelReason  string     `json:"model_reason"`
}

// flushProposals appends proposals that have not been recorded for the same
// item and content already. Failures are returned for the caller to log at
// warn; they never fail a page.
func (p *Pipeline) flushProposals(ctx context.Context, fileID string, run *fileRun) error {
	if len(run.proposals) == 0 {
		return nil
	}
	if strings.TrimSpace(p.proposalsPath) == "" {
		p.log.Warn("proposals file is not configured; proposals are not recorded",
			"file_id", fileID, "proposals", len(run.proposals))
		return nil
	}

	shown := map[string]bool{}
	if actions, err := p.store.RecentActions(ctx, actionScanLimit); err != nil {
		// Recording a duplicate is better than losing the proposal.
		p.log.Warn("could not read the action log for proposal deduplication", "error", err)
	} else {
		for _, action := range actions {
			if action.Kind == proposalActionKind {
				shown[action.Ref+"|"+action.Detail] = true
			}
		}
	}

	fresh := make([]proposal, 0, len(run.proposals))
	queued := make(map[string]bool, len(run.proposals))
	for _, prop := range run.proposals {
		key := prop.ItemID + "|" + prop.PayloadHash
		if shown[key] || queued[key] {
			continue
		}
		queued[key] = true
		fresh = append(fresh, prop)
	}
	if len(fresh) == 0 {
		return nil
	}

	if err := p.appendProposals(run.filePath, fresh); err != nil {
		return err
	}
	for _, prop := range fresh {
		if err := p.store.LogAction(ctx, proposalActionKind, prop.ItemID, prop.PayloadHash); err != nil {
			p.log.Warn("could not record proposed item", "item_id", prop.ItemID, "error", err)
		}
	}
	return nil
}

func (p *Pipeline) appendProposals(filePath string, proposals []proposal) error {
	timestamp := p.now().In(p.loc).Format(time.RFC3339)
	var b strings.Builder
	for _, prop := range proposals {
		record := proposalRecord{
			Timestamp:    timestamp,
			NotebookPath: filePath,
			Page:         prop.Page,
			PageID:       prop.PageID,
			Kind:         prop.Kind,
			Text:         prop.Text,
			Quote:        prop.Quote,
			Due:          prop.Due,
			Start:        timePointer(prop.Start),
			End:          timePointer(prop.End),
			AllDay:       prop.AllDay,
			Group:        prop.Group,
			Confidence:   prop.Confidence,
			HeldBack:     prop.HeldBack,
			ModelReason:  prop.Note,
		}
		line, err := json.Marshal(record)
		if err != nil {
			return fmt.Errorf("encode proposal: %w", err)
		}
		b.Write(line)
		b.WriteByte('\n')
	}

	file, err := os.OpenFile(p.proposalsPath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return fmt.Errorf("open proposals file: %w", err)
	}
	if err := file.Chmod(0o600); err != nil {
		_ = file.Close()
		return fmt.Errorf("set proposals file mode: %w", err)
	}
	if _, err := file.WriteString(b.String()); err != nil {
		_ = file.Close()
		return fmt.Errorf("append proposals file: %w", err)
	}
	if err := file.Close(); err != nil {
		return fmt.Errorf("close proposals file: %w", err)
	}
	return nil
}
