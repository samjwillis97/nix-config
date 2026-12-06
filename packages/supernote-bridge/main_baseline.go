package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"sort"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/config"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/pipeline"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/watch"
)

type notebookLister interface {
	ListFiles(ctx context.Context, path string, recursive bool) ([]opc.Note, error)
}

type notebookBaseliner interface {
	Baseline(ctx context.Context, fileID string, keepLast int) (pipeline.BaselineResult, error)
}

// runBaseline records the current text of every page in every notebook under
// the watched folders as already handled, without calling the model or writing
// to OPC or Fastmail.
func runBaseline(ctx context.Context, args []string, stdout, stderr io.Writer, getenv func(string) string, logger *slog.Logger) int {
	fs := flag.NewFlagSet("baseline", flag.ContinueOnError)
	fs.SetOutput(stderr)
	keepLast := fs.Int("keep-last", 1, "leave this many of the newest non-blank pages per notebook to be processed next; 0 marks every page")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *keepLast < 0 {
		fmt.Fprintln(stderr, "supernote-bridge baseline: --keep-last must not be negative")
		return 2
	}

	cfg, err := config.Load(getenv)
	if err != nil {
		logger.Error("supernote-bridge baseline failed", "error", err)
		return 1
	}
	store, err := state.Open(cfg.StateDir)
	if err != nil {
		logger.Error("supernote-bridge baseline failed", "error", err)
		return 1
	}
	defer func() {
		if err := store.Close(); err != nil {
			logger.Error("close state database", "error", err)
		}
	}()

	client := opc.NewClient(cfg.OPC.MCPURL, cfg.OPC.APIKey, &http.Client{Timeout: 60 * time.Second})
	p := pipeline.New(pipeline.Options{OPC: client, Store: store, Loc: cfg.Loc, Logger: logger})
	if err := baselineNotebooks(ctx, cfg.WatchPrefixes, cfg.ExcludePaths, *keepLast, client, p, stdout); err != nil {
		logger.Error("supernote-bridge baseline failed", "error", err)
		return 1
	}
	return 0
}

func baselineNotebooks(
	ctx context.Context,
	prefixes, excludes []string,
	keepLast int,
	lister notebookLister,
	baseliner notebookBaseliner,
	out io.Writer,
) error {
	if len(prefixes) == 0 {
		return errors.New("no watched folders are configured")
	}
	filter := watch.NewFilter(prefixes, excludes)
	notebooks := map[string]opc.Note{}
	for _, prefix := range prefixes {
		notes, err := lister.ListFiles(ctx, prefix, true)
		if err != nil {
			return fmt.Errorf("list notebooks under %q: %w", prefix, err)
		}
		for _, note := range notes {
			normalized := watch.Normalize(note.Path)
			if normalized == "" || !filter.Matches(normalized) {
				continue
			}
			if _, seen := notebooks[normalized]; !seen {
				notebooks[normalized] = note
			}
		}
	}

	paths := make([]string, 0, len(notebooks))
	for normalized := range notebooks {
		paths = append(paths, normalized)
	}
	sort.Strings(paths)
	for _, normalized := range paths {
		note := notebooks[normalized]
		result, err := baseliner.Baseline(ctx, note.FileID, keepLast)
		if err != nil {
			return fmt.Errorf("baseline %q: %w", note.Path, err)
		}
		fmt.Fprintf(out, "%s: marked %d page(s) as handled, left %d for the next run, skipped %d\n",
			note.Path, result.Marked, result.Kept, result.Skipped)
	}
	return nil
}
