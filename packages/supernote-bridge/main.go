package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/bridge"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/config"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

func main() {
	logger := slog.New(slog.NewTextHandler(os.Stdout, nil))
	slog.SetDefault(logger)
	if err := run(logger); err != nil {
		logger.Error("supernote-bridge failed", "error", err)
		os.Exit(1)
	}
}

func run(logger *slog.Logger) error {
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}

	logger.Info("starting supernote-bridge",
		"listen", cfg.Listen,
		"state_dir", cfg.StateDir,
		"dry_run", cfg.DryRun,
		"reconcile_interval", cfg.ReconcileInterval,
		"notebooks", cfg.Notebooks,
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

	source := opc.NewClient(cfg.OPC.MCPURL, cfg.OPC.APIKey, &http.Client{Timeout: 30 * time.Second})
	b := bridge.New(bridge.Options{
		Source:            source,
		Store:             store,
		WebhookSecret:     cfg.WebhookSecret,
		Notebooks:         cfg.Notebooks,
		ReconcileInterval: cfg.ReconcileInterval,
		Logger:            logger,
	})

	srv := &http.Server{
		Addr:              cfg.Listen,
		Handler:           b.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	workerCtx, stopWorker := context.WithCancel(context.Background())
	defer stopWorker()
	workerDone := make(chan struct{})
	go func() {
		defer close(workerDone)
		b.Run(workerCtx)
	}()

	serveErr := make(chan error, 1)
	go func() {
		serveErr <- srv.ListenAndServe()
	}()

	select {
	case <-ctx.Done():
		logger.Info("shutdown signal received")
	case err := <-serveErr:
		stopWorker()
		<-workerDone
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return fmt.Errorf("HTTP server: %w", err)
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.Error("HTTP server shutdown failed", "error", err)
	}
	stopWorker()
	<-workerDone
	return nil
}
