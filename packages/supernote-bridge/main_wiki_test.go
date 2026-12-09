package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/config"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

// TestRunWikiHonoursSubscriberEventFilters checks the wiki command end to end:
// the request.created event it commits reaches an unfiltered subscriber but not
// one filtered to review.decided. The test runs the command against a temporary
// state database, then reads the outbox the command wrote.
func TestRunWikiHonoursSubscriberEventFilters(t *testing.T) {
	dir := t.TempDir()
	stateDir := filepath.Join(dir, "state")
	urlPath := filepath.Join(dir, "subscriber-url")
	secretPath := filepath.Join(dir, "subscriber-secret")
	opcKeyPath := filepath.Join(dir, "opc-api-key")
	webhookSecretPath := filepath.Join(dir, "webhook-secret")
	for path, value := range map[string]string{
		urlPath:           "https://hooks.example.invalid/webhook\n",
		secretPath:        "subscriber-secret\n",
		opcKeyPath:        "opc-key\n",
		webhookSecretPath: "webhook-secret\n",
	} {
		if err := os.WriteFile(path, []byte(value), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	env := map[string]string{
		config.EnvListen:                                "127.0.0.1:18090",
		config.EnvStateDir:                              stateDir,
		config.EnvOPCMCPURL:                             "http://127.0.0.1:18081/mcp",
		config.EnvOPCAPIKeyFile:                         opcKeyPath,
		config.EnvWebhookSecretFile:                     webhookSecretPath,
		config.EnvWebhookSubscribers:                    "amp,reviewer",
		"SUPERNOTE_BRIDGE_WEBHOOK_AMP_URL_FILE":         urlPath,
		"SUPERNOTE_BRIDGE_WEBHOOK_AMP_SECRET_FILE":      secretPath,
		"SUPERNOTE_BRIDGE_WEBHOOK_REVIEWER_URL_FILE":    urlPath,
		"SUPERNOTE_BRIDGE_WEBHOOK_REVIEWER_SECRET_FILE": secretPath,
		"SUPERNOTE_BRIDGE_WEBHOOK_REVIEWER_EVENTS":      "review.decided",
	}

	var stdout, stderr bytes.Buffer
	code := runWiki(context.Background(), nil, &stdout, &stderr,
		func(name string) string { return env[name] }, discardLogger())
	if code != 0 {
		t.Fatalf("runWiki exit code = %d, stderr = %q", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), "created wiki request") {
		t.Fatalf("stdout = %q, want a created request", stdout.String())
	}

	store, err := state.Open(stateDir)
	if err != nil {
		t.Fatalf("open state: %v", err)
	}
	defer func() { _ = store.Close() }()
	deliveries, err := store.DueWebhookDeliveries(context.Background(), time.Now().Add(time.Minute), 10)
	if err != nil {
		t.Fatalf("read due deliveries: %v", err)
	}
	if len(deliveries) != 1 {
		t.Fatalf("deliveries = %+v, want one for the unfiltered subscriber", deliveries)
	}
	if deliveries[0].Subscriber != "amp" || deliveries[0].EventType != state.WebhookRequestCreated {
		t.Fatalf("delivery = %+v, want request.created to amp only", deliveries[0])
	}
}
