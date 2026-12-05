package pipeline

import (
	"context"
	"errors"
	"fmt"
	"path"
	"strings"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/infer"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
)

const outboxReason = "supernote-bridge proposals"

// proposal is one item that was not written externally and must be shown in
// the outbox notebook.
type proposal struct {
	ItemID      string
	Page        int
	Kind        string
	Text        string
	Quote       string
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

func newProposal(item infer.Item, id string, page int, payloadHash string) proposal {
	return proposal{
		ItemID:      id,
		Page:        page,
		Kind:        item.Kind,
		Text:        item.Text,
		Quote:       item.Quote,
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

// flushOutbox appends one page listing proposals that have not been shown for
// the same item and content already. Failures are returned for the caller to
// log at warn; they never fail a page.
func (p *Pipeline) flushOutbox(ctx context.Context, fileID, filePath string, run *fileRun) error {
	if len(run.proposals) == 0 {
		return nil
	}
	if strings.TrimSpace(p.outbox.Dir) == "" || strings.TrimSpace(p.outbox.FileName) == "" {
		p.log.Warn("outbox is not configured; proposals are not shown",
			"file_id", fileID, "proposals", len(run.proposals))
		return nil
	}

	shown := map[string]bool{}
	if actions, err := p.store.RecentActions(ctx, actionScanLimit); err != nil {
		// Showing a duplicate is better than losing the proposal.
		p.log.Warn("could not read the action log for outbox deduplication", "error", err)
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
	if len(fresh) == 0 && !run.capHit {
		return nil
	}

	markdown := p.renderOutboxPage(filePath, fresh, run.capHit)
	if err := p.appendOutbox(ctx, markdown); err != nil {
		return err
	}
	for _, prop := range fresh {
		if err := p.store.LogAction(ctx, proposalActionKind, prop.ItemID, prop.PayloadHash); err != nil {
			p.log.Warn("could not record shown proposal", "item_id", prop.ItemID, "error", err)
		}
	}
	return nil
}

func (p *Pipeline) appendOutbox(ctx context.Context, markdown string) error {
	fullPath := path.Join(p.outbox.Dir, p.outbox.FileName)
	note, err := p.opc.FindFile(ctx, fullPath)
	switch {
	case err == nil:
		if err := p.opc.AppendPages(ctx, note.FileID, markdown, outboxReason); err != nil {
			return fmt.Errorf("append outbox pages: %w", err)
		}
		p.recordOutboxAction(ctx, "outbox_appended", fullPath)
		return nil
	case errors.Is(err, opc.ErrNotFound):
		title := strings.TrimSuffix(p.outbox.FileName, path.Ext(p.outbox.FileName))
		if title == "" {
			title = p.outbox.FileName
		}
		_, err := p.opc.UploadNote(ctx, p.outbox.Dir, p.outbox.FileName, title, markdown, outboxReason)
		if err == nil {
			p.recordOutboxAction(ctx, "outbox_created", fullPath)
			return nil
		}
		if !errors.Is(err, opc.ErrAlreadyExists) {
			return fmt.Errorf("create outbox notebook: %w", err)
		}
		note, findErr := p.opc.FindFile(ctx, fullPath)
		if findErr != nil {
			return fmt.Errorf("find outbox notebook after a create conflict: %w", findErr)
		}
		if err := p.opc.AppendPages(ctx, note.FileID, markdown, outboxReason); err != nil {
			return fmt.Errorf("append outbox pages: %w", err)
		}
		p.recordOutboxAction(ctx, "outbox_appended", fullPath)
		return nil
	default:
		return fmt.Errorf("find outbox notebook: %w", err)
	}
}

func (p *Pipeline) recordOutboxAction(ctx context.Context, kind, ref string) {
	if err := p.store.LogAction(ctx, kind, ref, ""); err != nil {
		p.log.Warn("could not record outbox write", "error", err)
	}
}

func (p *Pipeline) renderOutboxPage(filePath string, proposals []proposal, capHit bool) string {
	// The device renders single line breaks as spaces, so every line here is
	// its own paragraph or bullet.
	var b strings.Builder
	b.WriteString("# Supernote Bridge proposals\n\n")
	fmt.Fprintf(&b, "Timestamp: %s\n\n", p.now().In(p.loc).Format("2006-01-02 15:04 MST"))
	fmt.Fprintf(&b, "Notebook: %s\n\n", notebookName(filePath))

	for _, prop := range proposals {
		fmt.Fprintf(&b, "## %s: %s\n\n", prop.Kind, oneLine(prop.Text))
		fmt.Fprintf(&b, "- Page: %d\n", prop.Page)
		if when := p.proposalTime(prop); when != "" {
			fmt.Fprintf(&b, "- When: %s\n", when)
		}
		fmt.Fprintf(&b, "- Confidence: %.2f\n", prop.Confidence)
		if prop.HeldBack != "" {
			fmt.Fprintf(&b, "- Not written because: %s\n", oneLine(prop.HeldBack))
		}
		if prop.Note != "" {
			fmt.Fprintf(&b, "- Model note: %s\n", oneLine(prop.Note))
		}
		fmt.Fprintf(&b, "- Quote: %s\n\n", oneLine(prop.Quote))
	}
	if capHit {
		fmt.Fprintf(&b, "Write limit: at most %d tasks and events are written for one notebook in one run. "+
			"The items above are proposals only.\n", maxExternalWrites)
	}
	return b.String()
}

func (p *Pipeline) proposalTime(prop proposal) string {
	loc := p.loc
	switch prop.Kind {
	case "task":
		if prop.Due == nil {
			return "no due date stated"
		}
		due := prop.Due.In(loc)
		if prop.DueHasTime {
			return due.Format("2006-01-02 15:04 MST")
		}
		return due.Format("2006-01-02")
	case "event":
		if prop.Start.IsZero() {
			return ""
		}
		start := prop.Start.In(loc)
		end := prop.End
		if end.IsZero() {
			if prop.AllDay {
				end = prop.Start
			} else {
				end = prop.Start.Add(time.Hour)
			}
		}
		end = end.In(loc)
		if prop.AllDay {
			if start.Equal(end) {
				return start.Format("2006-01-02") + " (all day)"
			}
			return start.Format("2006-01-02") + " to " + end.Format("2006-01-02") + " (all day)"
		}
		if start.Equal(end) {
			return start.Format("2006-01-02 15:04 MST")
		}
		if start.Format("2006-01-02") == end.Format("2006-01-02") {
			return start.Format("2006-01-02 15:04") + " to " + end.Format("15:04 MST")
		}
		return start.Format("2006-01-02 15:04 MST") + " to " + end.Format("2006-01-02 15:04 MST")
	default:
		return ""
	}
}

func notebookName(filePath string) string {
	name := path.Base(strings.TrimSpace(filePath))
	if name == "" || name == "." || name == "/" {
		return "unknown notebook"
	}
	return name
}

func oneLine(text string) string {
	return strings.Join(strings.Fields(text), " ")
}
