// Package config loads the bridge's environment configuration.
package config

import (
	"fmt"
	"math"
	"os"
	"path"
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
	EnvCalDAVURL           = "SUPERNOTE_BRIDGE_CALDAV_URL"
	EnvCalDAVUser          = "SUPERNOTE_BRIDGE_CALDAV_USER"
	EnvCalDAVPasswordFile  = "SUPERNOTE_BRIDGE_CALDAV_PASSWORD_FILE"
	EnvCalendarName        = "SUPERNOTE_BRIDGE_CALENDAR_NAME"
	EnvTaskListName        = "SUPERNOTE_BRIDGE_TASK_LIST_NAME"
	EnvTimezone            = "SUPERNOTE_BRIDGE_TIMEZONE"
	EnvMinConfidence       = "SUPERNOTE_BRIDGE_MIN_CONFIDENCE"
	EnvTaskSyncInterval    = "SUPERNOTE_BRIDGE_TASK_SYNC_INTERVAL"
	EnvOutbox              = "SUPERNOTE_BRIDGE_OUTBOX"

	defaultNotebook         = "DAILY.note"
	structuredOutputNone    = "none"
	structuredOutputJSON    = "json_object"
	structuredOutputSchema  = "json_schema"
	defaultCalDAVURL        = "https://caldav.fastmail.com"
	defaultCalendarName     = "Supernote"
	defaultTaskListName     = "Supernote Tasks"
	defaultTimezone         = "Australia/Sydney"
	defaultMinConfidence    = 0.7
	defaultTaskSyncInterval = 2 * time.Minute
	defaultOutbox           = "/NOTE/Supernote Bridge.note"
)

// Config is the bridge's runtime configuration.
type Config struct {
	Listen            string
	StateDir          string
	OPC               OPCConfig
	WebhookSecret     []byte
	Notebooks         []string
	ReconcileInterval time.Duration
	LLM               LLMConfig
	CalDAV            CalDAVConfig
	CalendarName      string
	TaskListName      string
	Timezone          string
	Loc               *time.Location
	MinConfidence     float64
	TaskSyncInterval  time.Duration
	OutboxDir         string
	OutboxFileName    string
}

// OPCConfig identifies the Open Private Cloud MCP endpoint.
type OPCConfig struct {
	MCPURL string
	APIKey string
}

// LLMConfig is the OpenAI-compatible endpoint used for page inference.
type LLMConfig struct {
	BaseURL          string
	Model            string
	APIKeyFile       string
	APIKey           string
	StructuredOutput string
}

// Enabled reports whether page inference is configured.
func (c LLMConfig) Enabled() bool {
	return c.BaseURL != ""
}

// CalDAVConfig identifies the Fastmail CalDAV account and its credentials.
type CalDAVConfig struct {
	URL      string
	User     string
	Password string
}

// Enabled reports whether CalDAV is configured. A user is the switch: an
// anonymous CalDAV account is not supported.
func (c CalDAVConfig) Enabled() bool {
	return c.User != ""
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

	// Dry run was removed. A host that still sets it would believe nothing is
	// written, so refuse to start instead of ignoring the variable.
	if strings.TrimSpace(getenv(EnvDryRun)) != "" {
		return Config{}, fmt.Errorf("%s is no longer supported: the bridge always writes; unset it", EnvDryRun)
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

	cfg.CalDAV.URL = strings.TrimSpace(getenv(EnvCalDAVURL))
	if cfg.CalDAV.URL == "" {
		cfg.CalDAV.URL = defaultCalDAVURL
	}
	cfg.CalDAV.User = strings.TrimSpace(getenv(EnvCalDAVUser))
	if cfg.CalDAV.User != "" {
		passwordFile := strings.TrimSpace(getenv(EnvCalDAVPasswordFile))
		if passwordFile == "" {
			return Config{}, fmt.Errorf("%s is required when %s is set", EnvCalDAVPasswordFile, EnvCalDAVUser)
		}
		password, err := readSecretFile(EnvCalDAVPasswordFile, passwordFile)
		if err != nil {
			return Config{}, err
		}
		cfg.CalDAV.Password = password
	}

	cfg.CalendarName = strings.TrimSpace(getenv(EnvCalendarName))
	if cfg.CalendarName == "" {
		cfg.CalendarName = defaultCalendarName
	}
	cfg.TaskListName = strings.TrimSpace(getenv(EnvTaskListName))
	if cfg.TaskListName == "" {
		cfg.TaskListName = defaultTaskListName
	}

	cfg.Timezone = strings.TrimSpace(getenv(EnvTimezone))
	if cfg.Timezone == "" {
		cfg.Timezone = defaultTimezone
	}
	loc, err := time.LoadLocation(cfg.Timezone)
	if err != nil {
		return Config{}, fmt.Errorf("%s: load %q: %w", EnvTimezone, cfg.Timezone, err)
	}
	cfg.Loc = loc

	cfg.MinConfidence = defaultMinConfidence
	if raw := strings.TrimSpace(getenv(EnvMinConfidence)); raw != "" {
		value, err := strconv.ParseFloat(raw, 64)
		if err != nil {
			return Config{}, fmt.Errorf("%s: %q is not a number: %w", EnvMinConfidence, raw, err)
		}
		if math.IsNaN(value) || math.IsInf(value, 0) || value <= 0 || value > 1 {
			return Config{}, fmt.Errorf("%s must be in (0, 1], got %q", EnvMinConfidence, raw)
		}
		cfg.MinConfidence = value
	}

	cfg.TaskSyncInterval = defaultTaskSyncInterval
	if raw := strings.TrimSpace(getenv(EnvTaskSyncInterval)); raw != "" {
		interval, err := time.ParseDuration(raw)
		if err != nil {
			return Config{}, fmt.Errorf("%s: %q is not a duration: %w", EnvTaskSyncInterval, raw, err)
		}
		if interval < 0 {
			return Config{}, fmt.Errorf("%s must not be negative, got %q", EnvTaskSyncInterval, raw)
		}
		cfg.TaskSyncInterval = interval
	}

	cfg.OutboxDir, cfg.OutboxFileName, err = parseOutbox(getenv(EnvOutbox))
	if err != nil {
		return Config{}, err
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
	if cfg.LLM.Enabled() {
		if cfg.LLM.Model == "" {
			return Config{}, fmt.Errorf("%s is required when %s is set", EnvLLMModel, EnvLLMBaseURL)
		}
		if cfg.LLM.APIKeyFile != "" {
			apiKey, err := readSecretFile(EnvLLMAPIKeyFile, cfg.LLM.APIKeyFile)
			if err != nil {
				return Config{}, err
			}
			cfg.LLM.APIKey = apiKey
		}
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

// parseOutbox splits the outbox notebook path into the directory and file name
// the OPC upload tool expects.
func parseOutbox(raw string) (string, string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		raw = defaultOutbox
	}
	if !strings.HasPrefix(raw, "/") {
		return "", "", fmt.Errorf("%s must be an absolute path, got %q", EnvOutbox, raw)
	}
	dir, fileName := path.Split(raw)
	dir = strings.TrimSuffix(dir, "/")
	if dir == "" || fileName == "" || fileName == "." || fileName == ".." {
		return "", "", fmt.Errorf("%s must name a file below a directory, got %q", EnvOutbox, raw)
	}
	return dir, fileName, nil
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
