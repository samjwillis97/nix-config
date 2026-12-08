package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata"

	agentapi "github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/api"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/bridge"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/caldav"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/config"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/llm"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/pipeline"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/tasksync"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/webhook"
)

// envLogLevel selects the log level: debug, info (default), warn, or error.
// Debug also logs page text and raw model replies, so enable it only while
// diagnosing.
const envLogLevel = "SUPERNOTE_BRIDGE_LOG_LEVEL"

func main() {
	logger, err := newLogger(os.Getenv, os.Stdout)
	if err != nil {
		fmt.Fprintln(os.Stderr, "supernote-bridge:", err)
		os.Exit(2)
	}
	slog.SetDefault(logger)
	os.Exit(run(context.Background(), os.Args[1:], os.Stdout, os.Stderr, os.Getenv, logger))
}

func newLogger(getenv func(string) string, out io.Writer) (*slog.Logger, error) {
	var level slog.Level
	if raw := strings.TrimSpace(getenv(envLogLevel)); raw != "" {
		if err := level.UnmarshalText([]byte(raw)); err != nil {
			return nil, fmt.Errorf("%s must be debug, info, warn, or error, got %q", envLogLevel, raw)
		}
	}
	return slog.New(slog.NewTextHandler(out, &slog.HandlerOptions{Level: level})), nil
}

func run(ctx context.Context, args []string, stdout, stderr io.Writer, getenv func(string) string, logger *slog.Logger) int {
	command := "serve"
	if len(args) > 0 {
		command = args[0]
		for _, arg := range args[1:] {
			if arg == "-h" || arg == "--help" || arg == "help" {
				printCommandHelp(stdout, command)
				return 0
			}
		}
	}

	switch command {
	case "serve":
		return runServe(ctx, getenv, logger)
	case "init":
		return runInit(ctx, stdout, getenv, logger)
	case "doctor":
		return runDoctor(ctx, stdout, getenv, logger)
	case "baseline":
		return runBaseline(ctx, args[1:], stdout, stderr, getenv, logger)
	case "tasksync":
		return runTaskSync(ctx, args[1:], stdout, stderr, getenv, logger)
	case "wiki":
		return runWiki(ctx, args[1:], stdout, stderr, getenv, logger)
	case "eval":
		return runEval(ctx, args[1:], stdout, stderr, getenv, logger)
	case "help", "-h", "--help":
		printUsage(stdout)
		return 0
	default:
		fmt.Fprintf(stderr, "supernote-bridge: unknown command %q\n\n", command)
		printUsage(stderr)
		return 2
	}
}

func runServe(ctx context.Context, getenv func(string) string, logger *slog.Logger) int {
	if err := serve(ctx, getenv, logger); err != nil {
		logger.Error("supernote-bridge failed", "error", err)
		return 1
	}
	return 0
}

func serve(ctx context.Context, getenv func(string) string, logger *slog.Logger) error {
	cfg, err := config.Load(getenv)
	if err != nil {
		return err
	}

	logger.Info("starting supernote-bridge",
		"listen", cfg.Listen,
		"state_dir", cfg.StateDir,
		"reconcile_interval", cfg.ReconcileInterval,
		"watch_prefixes", cfg.WatchPrefixes,
		"exclude_paths", cfg.ExcludePaths,
		"inference", cfg.LLM.Enabled(),
		"caldav", cfg.CalDAV.Enabled(),
		"task_sync", cfg.CalDAV.Enabled() && cfg.TaskSyncInterval > 0,
		"task_sync_interval", cfg.TaskSyncInterval,
		"calendar", cfg.CalendarName,
		"task_list", cfg.TaskListName,
		"timezone", cfg.Timezone,
		"min_confidence", cfg.MinConfidence,
		"proposals_path", cfg.ProposalsPath,
		"api_listen", cfg.API.Listen,
		"api_domain", cfg.API.Domain,
		"webhook_subscribers", len(cfg.Webhooks.Subscribers),
	)

	store, err := state.Open(cfg.StateDir)
	if err != nil {
		return err
	}
	defer func() {
		if err := store.Close(); err != nil {
			logger.Error("close state database", "error", err)
		}
	}()

	subscriptions := make([]state.WebhookSubscriber, 0, len(cfg.Webhooks.Subscribers))
	webhookSubscribers := make([]webhook.Subscriber, 0, len(cfg.Webhooks.Subscribers))
	for _, subscriber := range cfg.Webhooks.Subscribers {
		subscriptions = append(subscriptions, state.WebhookSubscriber{
			Name:   subscriber.Name,
			Events: subscriber.Events,
		})
		webhookSubscribers = append(webhookSubscribers, webhook.Subscriber{
			Name:   subscriber.Name,
			URL:    subscriber.URL,
			Secret: subscriber.Secret,
		})
	}
	store.SetWebhookSubscribers(subscriptions)

	var dispatcher *webhook.Dispatcher
	if len(webhookSubscribers) > 0 {
		dispatcher, err = webhook.New(webhook.Options{
			Store:       store,
			Subscribers: webhookSubscribers,
			Logger:      logger,
			Now:         time.Now,
		})
		if err != nil {
			return err
		}
	}

	ctx, stop := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer stop()

	source := opc.NewClient(cfg.OPC.MCPURL, cfg.OPC.APIKey, &http.Client{Timeout: 30 * time.Second})

	var caldavClient *caldav.Client
	var calendarCol, taskListCol caldav.Collection
	if cfg.CalDAV.Enabled() {
		caldavClient = caldav.NewClient(cfg.CalDAV.URL, cfg.CalDAV.User, cfg.CalDAV.Password, &http.Client{Timeout: 30 * time.Second})
		calendarCol, err = caldavClient.EnsureCollection(ctx, cfg.CalendarName, []string{"VEVENT"})
		if err != nil {
			return fmt.Errorf("ensure Fastmail calendar %q: %w", cfg.CalendarName, err)
		}
		taskListCol, err = caldavClient.EnsureCollection(ctx, cfg.TaskListName, []string{"VTODO"})
		if err != nil {
			return fmt.Errorf("ensure Fastmail task list %q: %w", cfg.TaskListName, err)
		}
		logger.Info("Fastmail collections ready",
			"calendar", calendarCol.Name, "calendar_href", calendarCol.Href,
			"task_list", taskListCol.Name, "task_list_href", taskListCol.Href)
	}

	var fileHandler bridge.FileHandler
	if cfg.LLM.Enabled() {
		llmClient := llm.NewClient(cfg.LLM.BaseURL, cfg.LLM.Model, cfg.LLM.APIKey,
			llm.Mode(cfg.LLM.StructuredOutput), &http.Client{Timeout: 120 * time.Second})
		var calendarAPI pipeline.Calendar
		if cfg.CalDAV.Enabled() {
			calendarAPI = pipeline.NewCalendar(caldavClient, calendarCol)
		}
		fileHandler = pipeline.New(pipeline.Options{
			OPC:           source,
			LLM:           llmClient,
			Calendar:      calendarAPI,
			Store:         store,
			Loc:           cfg.Loc,
			MinConfidence: cfg.MinConfidence,
			ProposalsPath: cfg.ProposalsPath,
			Now:           time.Now,
			Logger:        logger,
		})
	} else {
		logger.Warn("page inference is disabled because SUPERNOTE_BRIDGE_LLM_BASE_URL is not set")
	}

	var jobs []bridge.Job
	if cfg.CalDAV.Enabled() && cfg.TaskSyncInterval > 0 {
		syncer := tasksync.New(tasksync.Options{
			OPC:    source,
			List:   tasksync.NewTaskList(caldavClient, taskListCol),
			Store:  store,
			Loc:    cfg.Loc,
			Now:    time.Now,
			Logger: logger,
		})
		jobs = append(jobs, bridge.Job{
			Name:     "task-sync",
			Interval: cfg.TaskSyncInterval,
			Run: func(ctx context.Context) error {
				result, err := syncer.Run(ctx)
				if err != nil {
					return err
				}
				logger.Info("task sync completed",
					"created_remote", result.CreatedRemote,
					"updated_remote", result.UpdatedRemote,
					"deleted_remote", result.DeletedRemote,
					"completed_local", result.CompletedLocal,
					"reopened_local", result.ReopenedLocal,
					"skipped", result.Skipped,
					"skipped_deletions", result.SkippedDeletions)
				return nil
			},
		})
	}

	b := bridge.New(bridge.Options{
		Source:            source,
		Store:             store,
		WebhookSecret:     cfg.WebhookSecret,
		WatchPrefixes:     cfg.WatchPrefixes,
		ExcludePaths:      cfg.ExcludePaths,
		ReconcileInterval: cfg.ReconcileInterval,
		Handler:           fileHandler,
		Jobs:              jobs,
		Logger:            logger,
	})

	srv := &http.Server{
		Addr:              cfg.Listen,
		Handler:           b.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	var apiSrv *http.Server
	if cfg.API.Enabled() {
		handler, err := agentapi.New(agentapi.Options{
			Store:       store,
			DeviceToken: cfg.API.DeviceToken,
			AgentToken:  cfg.API.AgentToken,
			Resolver:    source,
			Logger:      logger,
		})
		if err != nil {
			return err
		}
		apiSrv = &http.Server{
			Addr:              cfg.API.Listen,
			Handler:           handler.Handler(),
			ReadHeaderTimeout: 5 * time.Second,
		}
	}

	workerCtx, stopWorker := context.WithCancel(context.Background())
	defer stopWorker()
	workerDone := make(chan struct{})
	go func() {
		defer close(workerDone)
		b.Run(workerCtx)
	}()
	var webhookDone chan struct{}
	if dispatcher != nil {
		webhookDone = make(chan struct{})
		go func() {
			defer close(webhookDone)
			dispatcher.Run(workerCtx)
		}()
	}

	serveErr := make(chan error, 2)
	go func() {
		serveErr <- srv.ListenAndServe()
	}()
	if apiSrv != nil {
		go func() {
			serveErr <- apiSrv.ListenAndServe()
		}()
	}

	var runErr error
	select {
	case <-ctx.Done():
		logger.Info("shutdown signal received")
	case err := <-serveErr:
		if !errors.Is(err, http.ErrServerClosed) {
			runErr = fmt.Errorf("HTTP server: %w", err)
		}
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.Error("HTTP server shutdown failed", "error", err)
	}
	if apiSrv != nil {
		if err := apiSrv.Shutdown(shutdownCtx); err != nil {
			logger.Error("agent API shutdown failed", "error", err)
		}
	}
	stopWorker()
	<-workerDone
	if webhookDone != nil {
		<-webhookDone
	}
	return runErr
}
