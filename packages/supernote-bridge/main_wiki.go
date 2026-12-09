package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"log/slog"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/config"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

const wikiRequestInstruction = "Clean and fix the wiki in place. Follow the wiki-steward skill."

func parseWikiArgs(args []string, stderr io.Writer) error {
	fs := flag.NewFlagSet("wiki", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() {
		fmt.Fprint(stderr, `Usage: supernote-bridge wiki

Create one wiki request for the weekly wiki steward and leave it for the
configured webhook subscribers to pick up. Exits without creating a second
request while a wiki request is open or claimed and less than six days old; an
older request is marked failed and replaced.
`)
	}
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 0 {
		return fmt.Errorf("supernote-bridge wiki: unexpected argument %q", fs.Arg(0))
	}
	return nil
}

// runWiki creates the weekly wiki request in the bridge's state database. The
// running bridge's webhook worker delivers the request.created event to every
// configured subscriber whose event filter accepts it, exactly as it does for a
// device-created request.
func runWiki(ctx context.Context, args []string, stdout, stderr io.Writer, getenv func(string) string, logger *slog.Logger) int {
	if err := parseWikiArgs(args, stderr); err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}

	cfg, err := config.Load(getenv)
	if err != nil {
		logger.Error("supernote-bridge wiki failed", "error", err)
		return 1
	}
	if len(cfg.Webhooks.Subscribers) == 0 {
		logger.Error("supernote-bridge wiki failed", "error", "no webhook subscribers are configured")
		return 1
	}
	store, err := state.Open(cfg.StateDir)
	if err != nil {
		logger.Error("supernote-bridge wiki failed", "error", err)
		return 1
	}
	defer func() {
		if err := store.Close(); err != nil {
			logger.Error("close state database", "error", err)
		}
	}()

	subscribers := make([]state.WebhookSubscriber, 0, len(cfg.Webhooks.Subscribers))
	for _, subscriber := range cfg.Webhooks.Subscribers {
		subscribers = append(subscribers, state.WebhookSubscriber{
			Name:   subscriber.Name,
			Events: subscriber.Events,
		})
	}
	store.SetWebhookSubscribers(subscribers)

	request, created, err := store.CreateWikiRequest(ctx, wikiRequestInstruction)
	if err != nil {
		logger.Error("supernote-bridge wiki failed", "error", err)
		return 1
	}
	if !created {
		fmt.Fprintf(stdout, "wiki request %s is already %s; nothing created\n", request.ID, request.Status)
		return 0
	}
	fmt.Fprintf(stdout, "created wiki request %s\n", request.ID)
	return 0
}
