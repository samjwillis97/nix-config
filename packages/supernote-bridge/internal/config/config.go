// Package config loads the bridge's environment configuration.
package config

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	EnvListen              = "SUPERNOTE_BRIDGE_LISTEN"
	EnvStateDir            = "SUPERNOTE_BRIDGE_STATE_DIR"
	EnvOPCMCPURL           = "SUPERNOTE_BRIDGE_OPC_MCP_URL"
	EnvOPCAPIKeyFile       = "SUPERNOTE_BRIDGE_OPC_API_KEY_FILE"
	EnvWebhookSecretFile   = "SUPERNOTE_BRIDGE_WEBHOOK_SECRET_FILE"
	EnvNotebooks           = "SUPERNOTE_BRIDGE_NOTEBOOKS"
	EnvDryRun              = "SUPERNOTE_BRIDGE_DRY_RUN"
	EnvReconcileInterval   = "SUPERNOTE_BRIDGE_RECONCILE_INTERVAL"
	EnvLLMBaseURL          = "SUPERNOTE_BRIDGE_LLM_BASE_URL"
	EnvLLMModel            = "SUPERNOTE_BRIDGE_LLM_MODEL"
	EnvLLMAPIKeyFile       = "SUPERNOTE_BRIDGE_LLM_API_KEY_FILE"
	EnvLLMStructuredOutput = "SUPERNOTE_BRIDGE_LLM_STRUCTURED_OUTPUT"
	defaultNotebook        = "DAILY.note"
	structuredOutputNone   = "none"
	structuredOutputJSON   = "json_object"
	structuredOutputSchema = "json_schema"
)

// Config is the bridge's runtime configuration.
type Config struct {
	Listen            string
	StateDir          string
	OPC               OPCConfig
	WebhookSecret     []byte
	Notebooks         []string
	DryRun            bool
	ReconcileInterval time.Duration
	LLM               LLMConfig
}

// OPCConfig identifies the Open Private Cloud MCP endpoint.
type OPCConfig struct {
	MCPURL string
	APIKey string
}

// LLMConfig is parsed now and used by later phases.
type LLMConfig struct {
	BaseURL          string
	Model            string
	APIKeyFile       string
	StructuredOutput string
}

// Load reads configuration from getenv, failing on missing required values.
func Load(getenv func(string) string) (Config, error) {
	var cfg Config
	var missing []string

	required := func(name string) string {
		value := strings.TrimSpace(getenv(name))
		if value == "" {
			missing = append(missing, name)
		}
		return value
	}

	cfg.Listen = required(EnvListen)
	cfg.StateDir = required(EnvStateDir)
	cfg.OPC.MCPURL = required(EnvOPCMCPURL)
	opcAPIKeyFile := required(EnvOPCAPIKeyFile)
	webhookSecretFile := required(EnvWebhookSecretFile)
	if len(missing) > 0 {
		return Config{}, fmt.Errorf("missing required environment variable(s): %s", strings.Join(missing, ", "))
	}

	apiKey, err := readSecretFile(EnvOPCAPIKeyFile, opcAPIKeyFile)
	if err != nil {
		return Config{}, err
	}
	cfg.OPC.APIKey = apiKey

	webhookSecret, err := readSecretFile(EnvWebhookSecretFile, webhookSecretFile)
	if err != nil {
		return Config{}, err
	}
	cfg.WebhookSecret = []byte(webhookSecret)

	cfg.Notebooks, err = parseNotebooks(getenv(EnvNotebooks))
	if err != nil {
		return Config{}, err
	}

	cfg.DryRun = true
	if raw := strings.TrimSpace(getenv(EnvDryRun)); raw != "" {
		value, err := strconv.ParseBool(raw)
		if err != nil {
			return Config{}, fmt.Errorf("%s: %q is not a boolean: %w", EnvDryRun, raw, err)
		}
		cfg.DryRun = value
	}

	if raw := strings.TrimSpace(getenv(EnvReconcileInterval)); raw != "" {
		interval, err := time.ParseDuration(raw)
		if err != nil {
			return Config{}, fmt.Errorf("%s: %q is not a duration: %w", EnvReconcileInterval, raw, err)
		}
		if interval <= 0 {
			return Config{}, fmt.Errorf("%s must be a positive duration, got %q", EnvReconcileInterval, raw)
		}
		cfg.ReconcileInterval = interval
	}

	cfg.LLM = LLMConfig{
		BaseURL:          strings.TrimSpace(getenv(EnvLLMBaseURL)),
		Model:            strings.TrimSpace(getenv(EnvLLMModel)),
		APIKeyFile:       strings.TrimSpace(getenv(EnvLLMAPIKeyFile)),
		StructuredOutput: strings.TrimSpace(getenv(EnvLLMStructuredOutput)),
	}
	if cfg.LLM.StructuredOutput == "" {
		cfg.LLM.StructuredOutput = structuredOutputJSON
	}
	switch cfg.LLM.StructuredOutput {
	case structuredOutputSchema, structuredOutputJSON, structuredOutputNone:
	default:
		return Config{}, fmt.Errorf("%s must be one of %s, %s, %s; got %q",
			EnvLLMStructuredOutput, structuredOutputSchema, structuredOutputJSON, structuredOutputNone, cfg.LLM.StructuredOutput)
	}

	return cfg, nil
}

func readSecretFile(name, path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("%s: read %q: %w", name, path, err)
	}
	value := strings.TrimSpace(string(data))
	if value == "" {
		return "", fmt.Errorf("%s: file %q is empty", name, path)
	}
	return value, nil
}

func parseNotebooks(raw string) ([]string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return []string{defaultNotebook}, nil
	}
	var notebooks []string
	for _, part := range strings.Split(raw, ",") {
		if name := strings.TrimSpace(part); name != "" {
			notebooks = append(notebooks, name)
		}
	}
	if len(notebooks) == 0 {
		return nil, fmt.Errorf("%s must contain at least one notebook file name", EnvNotebooks)
	}
	return notebooks, nil
}
