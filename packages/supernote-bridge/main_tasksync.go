package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/caldav"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/config"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/tasksync"
)

type taskSyncOptions struct {
	DryRun           bool
	ConfirmDeletions int
}

func parseTaskSyncArgs(args []string, stderr io.Writer) (taskSyncOptions, error) {
	fs := flag.NewFlagSet("tasksync", flag.ContinueOnError)
	fs.SetOutput(stderr)
	var opts taskSyncOptions
	fs.BoolVar(&opts.DryRun, "dry-run", false, "print the pending VTODO deletion count and OPC task IDs without writing")
	fs.IntVar(&opts.ConfirmDeletions, "confirm-deletions", 0, "run one pass allowing exactly N pending VTODO deletions")
	fs.Usage = func() {
		fmt.Fprint(stderr, `Usage: supernote-bridge tasksync (--dry-run | --confirm-deletions N)

Run one task-sync pass, or inspect the deletions waiting for approval.
`)
	}
	if err := fs.Parse(args); err != nil {
		return taskSyncOptions{}, err
	}
	if fs.NArg() != 0 {
		return taskSyncOptions{}, fmt.Errorf("supernote-bridge tasksync: unexpected argument %q", fs.Arg(0))
	}

	confirmSet := false
	fs.Visit(func(f *flag.Flag) {
		if f.Name == "confirm-deletions" {
			confirmSet = true
		}
	})
	if opts.DryRun == confirmSet {
		return taskSyncOptions{}, errors.New("supernote-bridge tasksync: provide exactly one of --dry-run or --confirm-deletions N")
	}
	if confirmSet && opts.ConfirmDeletions < 0 {
		return taskSyncOptions{}, fmt.Errorf("supernote-bridge tasksync: --confirm-deletions must not be negative, got %d", opts.ConfirmDeletions)
	}
	return opts, nil
}

// runTaskSync either reports the mapped OPC tasks whose VTODOs are waiting for
// deletion, or runs one pass with an operator-approved deletion limit.
func runTaskSync(ctx context.Context, args []string, stdout, stderr io.Writer, getenv func(string) string, logger *slog.Logger) int {
	opts, err := parseTaskSyncArgs(args, stderr)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}

	cfg, err := config.Load(getenv)
	if err != nil {
		logger.Error("supernote-bridge tasksync failed", "error", err)
		return 1
	}
	store, err := state.Open(cfg.StateDir)
	if err != nil {
		logger.Error("supernote-bridge tasksync failed", "error", err)
		return 1
	}
	defer func() {
		if err := store.Close(); err != nil {
			logger.Error("close state database", "error", err)
		}
	}()

	client := opc.NewClient(cfg.OPC.MCPURL, cfg.OPC.APIKey, &http.Client{Timeout: 60 * time.Second})
	if opts.DryRun {
		syncer := tasksync.New(tasksync.Options{OPC: client, Store: store, Loc: cfg.Loc, Logger: logger})
		pending, err := syncer.PendingDeletions(ctx)
		if err != nil {
			logger.Error("supernote-bridge tasksync failed", "error", err)
			return 1
		}
		fmt.Fprintf(stdout, "pending VTODO deletions: %d (automatic limit %d)\n", len(pending), tasksync.MaxDeletions)
		for _, mapping := range pending {
			fmt.Fprintf(stdout, "  %s\n", mapping.OPCTaskID)
		}
		if len(pending) > tasksync.MaxDeletions {
			fmt.Fprintf(stdout, "approve the batch with: supernote-bridge tasksync --confirm-deletions %d\n", len(pending))
		}
		return 0
	}

	if !cfg.CalDAV.Enabled() {
		logger.Error("supernote-bridge tasksync failed", "error", errCalDAVDisabled)
		return 1
	}
	caldavClient := caldav.NewClient(cfg.CalDAV.URL, cfg.CalDAV.User, cfg.CalDAV.Password, &http.Client{Timeout: 30 * time.Second})
	taskList, err := caldavClient.EnsureCollection(ctx, cfg.TaskListName, []string{"VTODO"})
	if err != nil {
		logger.Error("supernote-bridge tasksync failed", "error", err)
		return 1
	}
	syncer := tasksync.New(tasksync.Options{
		OPC:    client,
		List:   tasksync.NewTaskList(caldavClient, taskList),
		Store:  store,
		Loc:    cfg.Loc,
		Now:    time.Now,
		Logger: logger,
	})
	result, err := syncer.RunWithDeletionLimit(ctx, opts.ConfirmDeletions)
	if err != nil {
		logger.Error("supernote-bridge tasksync failed", "error", err)
		return 1
	}
	fmt.Fprintf(stdout, "VTODO sync: deleted %d, created %d, updated %d, completed %d, reopened %d, skipped %d, skipped deletions %d\n",
		result.DeletedRemote, result.CreatedRemote, result.UpdatedRemote, result.CompletedLocal,
		result.ReopenedLocal, result.Skipped, result.SkippedDeletions)
	return 0
}
