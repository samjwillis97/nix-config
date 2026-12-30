// Package config loads the bridge's environment configuration.
package config

import (
	"fmt"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/watch"
)

const (
	EnvListen              = "SUPERNOTE_BRIDGE_LISTEN"
	EnvStateDir            = "SUPERNOTE_BRIDGE_STATE_DIR"
	EnvOPCMCPURL           = "SUPERNOTE_BRIDGE_OPC_MCP_URL"
	EnvOPCAPIKeyFile       = "SUPERNOTE_BRIDGE_OPC_API_KEY_FILE"
	EnvWebhookSecretFile   = "SUPERNOTE_BRIDGE_WEBHOOK_SECRET_FILE"
	EnvWatchPrefixes       = "SUPERNOTE_BRIDGE_WATCH_PREFIXES"
	EnvExcludePaths        = "SUPERNOTE_BRIDGE_EXCLUDE_PATHS"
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
	EnvAPIListen           = "SUPERNOTE_BRIDGE_API_LISTEN"
	EnvAPIDeviceTokenFile  = "SUPERNOTE_BRIDGE_API_DEVICE_TOKEN_FILE"
	EnvAPIAgentTokenFile   = "SUPERNOTE_BRIDGE_API_AGENT_TOKEN_FILE"
	EnvAPIDomain           = "SUPERNOTE_BRIDGE_API_DOMAIN"
	EnvWebhookSubscribers  = "SUPERNOTE_BRIDGE_WEBHOOK_SUBSCRIBERS"

	defaultWatchPrefix      = "/NOTE"
	proposalsFileName       = "proposals.jsonl"
	structuredOutputNone    = "none"
	structuredOutputJSON    = "json_object"
	structuredOutputSchema  = "json_schema"
	defaultCalDAVURL        = "https://caldav.fastmail.com"
	defaultCalendarName     = "Supernote"
	defaultTaskListName     = "Supernote Tasks"
	defaultTimezone         = "Australia/Sydney"
	defaultMinConfidence    = 0.7
	defaultTaskSyncInterval = 2 * time.Minute
)

// Config is the bridge's runtime configuration.
type Config struct {
	Listen            string
	StateDir          string
	ProposalsPath     string
	OPC               OPCConfig
	WebhookSecret     []byte
	WatchPrefixes     []string
	ExcludePaths      []string
	ReconcileInterval time.Duration
	LLM               LLMConfig
	CalDAV            CalDAVConfig
	CalendarName      string
	TaskListName      string
	Timezone          string
	Loc               *time.Location
	MinConfidence     float64
	TaskSyncInterval  time.Duration
	API               APIConfig
	Webhooks          WebhookConfig
}

// WebhookConfig lists outbound event subscribers. A subscriber's URL and
// secret are read from files so neither value enters the Nix store.
type WebhookConfig struct {
	Subscribers []WebhookSubscriber
}

// WebhookSubscriber is one configured receiver. URL is secret because a
// webhook URL such as Amp's acts as a password. Events filters the event types
// the subscriber receives; nil receives every event type.
type WebhookSubscriber struct {
	Name   string
	URL    string
	Secret []byte
	Events []string
}

// APIConfig is the authenticated device/agent API. An empty Listen disables
// the listener.
type APIConfig struct {
	Listen      string
	Domain      string
	DeviceToken []byte
	AgentToken  []byte
}

// Enabled reports whether the API listener is configured.
func (c APIConfig) Enabled() bool {
	return c.Listen != ""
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

	cfg.API.Listen = strings.TrimSpace(getenv(EnvAPIListen))
	cfg.API.Domain = strings.TrimSpace(getenv(EnvAPIDomain))
	if cfg.API.Enabled() {
		deviceTokenFile := strings.TrimSpace(getenv(EnvAPIDeviceTokenFile))
		agentTokenFile := strings.TrimSpace(getenv(EnvAPIAgentTokenFile))
		if deviceTokenFile == "" {
			return Config{}, fmt.Errorf("%s is required when %s is set", EnvAPIDeviceTokenFile, EnvAPIListen)
		}
		if agentTokenFile == "" {
			return Config{}, fmt.Errorf("%s is required when %s is set", EnvAPIAgentTokenFile, EnvAPIListen)
		}
		deviceToken, err := readSecretFile(EnvAPIDeviceTokenFile, deviceTokenFile)
		if err != nil {
			return Config{}, err
		}
		agentToken, err := readSecretFile(EnvAPIAgentTokenFile, agentTokenFile)
		if err != nil {
			return Config{}, err
		}
		if deviceToken == agentToken {
			return Config{}, fmt.Errorf("%s and %s must contain different tokens",
				EnvAPIDeviceTokenFile, EnvAPIAgentTokenFile)
		}
		cfg.API.DeviceToken = []byte(deviceToken)
		cfg.API.AgentToken = []byte(agentToken)
	}

	cfg.Webhooks.Subscribers, err = loadWebhookSubscribers(getenv)
	if err != nil {
		return Config{}, err
	}

	cfg.ProposalsPath = filepath.Join(cfg.StateDir, proposalsFileName)

	cfg.WatchPrefixes, err = parseWatchPrefixes(getenv(EnvWatchPrefixes))
	if err != nil {
		return Config{}, err
	}
	cfg.ExcludePaths, err = parseExcludePaths(getenv(EnvExcludePaths))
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

func loadWebhookSubscribers(getenv func(string) string) ([]WebhookSubscriber, error) {
	raw := strings.TrimSpace(getenv(EnvWebhookSubscribers))
	if raw == "" {
		return nil, nil
	}
	var subscribers []WebhookSubscriber
	seen := make(map[string]bool)
	for _, part := range strings.Split(raw, ",") {
		name := strings.TrimSpace(part)
		if name == "" {
			continue
		}
		if !validWebhookSubscriberName(name) {
			return nil, fmt.Errorf("%s: subscriber name %q must contain only letters, digits, _ and -",
				EnvWebhookSubscribers, name)
		}
		envName := webhookEnvName(name)
		if seen[envName] {
			return nil, fmt.Errorf("%s: subscriber names collide after environment normalization at %q",
				EnvWebhookSubscribers, name)
		}
		seen[envName] = true

		urlEnv := webhookSubscriberEnv(name, "URL_FILE")
		secretEnv := webhookSubscriberEnv(name, "SECRET_FILE")
		urlFile := strings.TrimSpace(getenv(urlEnv))
		if urlFile == "" {
			return nil, fmt.Errorf("%s is required for webhook subscriber %q", urlEnv, name)
		}
		secretFile := strings.TrimSpace(getenv(secretEnv))
		if secretFile == "" {
			return nil, fmt.Errorf("%s is required for webhook subscriber %q", secretEnv, name)
		}
		urlValue, err := readSecretFile(urlEnv, urlFile)
		if err != nil {
			return nil, err
		}
		parsed, err := url.Parse(urlValue)
		if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" {
			return nil, fmt.Errorf("%s must contain an http or https URL", urlEnv)
		}
		secret, err := readSecretFile(secretEnv, secretFile)
		if err != nil {
			return nil, err
		}
		eventsEnv := webhookSubscriberEnv(name, "EVENTS")
		events, err := parseWebhookEvents(eventsEnv, getenv(eventsEnv))
		if err != nil {
			return nil, err
		}
		subscribers = append(subscribers, WebhookSubscriber{
			Name:   name,
			URL:    urlValue,
			Secret: []byte(secret),
			Events: events,
		})
	}
	return subscribers, nil
}

// parseWebhookEvents reads one subscriber's event-type filter. An unset or
// empty value means every event type; a set value must name at least one type
// the outbox emits.
func parseWebhookEvents(envName, raw string) ([]string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	var events []string
	seen := make(map[string]bool)
	for _, part := range strings.Split(raw, ",") {
		eventType := strings.TrimSpace(part)
		if eventType == "" {
			continue
		}
		if !state.ValidWebhookEventType(eventType) {
			return nil, fmt.Errorf("%s: unknown event type %q", envName, eventType)
		}
		if seen[eventType] {
			continue
		}
		seen[eventType] = true
		events = append(events, eventType)
	}
	if len(events) == 0 {
		return nil, fmt.Errorf("%s must list at least one event type", envName)
	}
	return events, nil
}

func validWebhookSubscriberName(name string) bool {
	if name == "" {
		return false
	}
	for _, r := range name {
		switch {
		case r >= 'a' && r <= 'z':
		case r >= 'A' && r <= 'Z':
		case r >= '0' && r <= '9':
		case r == '_' || r == '-':
		default:
			return false
		}
	}
	return true
}

func webhookEnvName(name string) string {
	return strings.ReplaceAll(strings.ToUpper(name), "-", "_")
}

func webhookSubscriberEnv(name, suffix string) string {
	return "SUPERNOTE_BRIDGE_WEBHOOK_" + webhookEnvName(name) + "_" + suffix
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

func parseWatchPrefixes(raw string) ([]string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return []string{defaultWatchPrefix}, nil
	}
	prefixes := parsePathList(raw)
	if len(prefixes) == 0 {
		return nil, fmt.Errorf("%s must contain at least one folder prefix", EnvWatchPrefixes)
	}
	return prefixes, nil
}

func parseExcludePaths(raw string) ([]string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	return parsePathList(raw), nil
}

func parsePathList(raw string) []string {
	var paths []string
	for _, part := range strings.Split(raw, ",") {
		normalized := watch.Normalize(part)
		if normalized == "" {
			continue
		}
		paths = append(paths, normalized)
	}
	return paths
}
