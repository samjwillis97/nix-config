package config

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func validEnv(t *testing.T) map[string]string {
	t.Helper()
	dir := t.TempDir()
	apiKeyPath := filepath.Join(dir, "opc-api-key")
	secretPath := filepath.Join(dir, "webhook-secret")
	if err := os.WriteFile(apiKeyPath, []byte("  sn_test_key\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(secretPath, []byte("\twebhook-secret \n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return map[string]string{
		EnvListen:            "127.0.0.1:8080",
		EnvStateDir:          filepath.Join(dir, "state"),
		EnvOPCMCPURL:         "http://127.0.0.1:18081/mcp",
		EnvOPCAPIKeyFile:     apiKeyPath,
		EnvWebhookSecretFile: secretPath,
	}
}

func loadEnv(env map[string]string) (Config, error) {
	return Load(func(name string) string { return env[name] })
}

func TestLoadDefaultsAndTrimsSecrets(t *testing.T) {
	env := validEnv(t)
	cfg, err := loadEnv(env)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}

	if cfg.Listen != env[EnvListen] {
		t.Errorf("Listen = %q, want %q", cfg.Listen, env[EnvListen])
	}
	if cfg.StateDir != env[EnvStateDir] {
		t.Errorf("StateDir = %q, want %q", cfg.StateDir, env[EnvStateDir])
	}
	if cfg.OPC.MCPURL != env[EnvOPCMCPURL] {
		t.Errorf("OPC.MCPURL = %q, want %q", cfg.OPC.MCPURL, env[EnvOPCMCPURL])
	}
	if cfg.OPC.APIKey != "sn_test_key" {
		t.Errorf("OPC.APIKey = %q, want trimmed sn_test_key", cfg.OPC.APIKey)
	}
	if string(cfg.WebhookSecret) != "webhook-secret" {
		t.Errorf("WebhookSecret = %q, want trimmed webhook-secret", cfg.WebhookSecret)
	}
	if !slices.Equal(cfg.WatchPrefixes, []string{"/NOTE"}) {
		t.Errorf("WatchPrefixes = %v, want [/NOTE]", cfg.WatchPrefixes)
	}
	if len(cfg.ExcludePaths) != 0 {
		t.Errorf("ExcludePaths = %v, want none", cfg.ExcludePaths)
	}
	wantProposalsPath := filepath.Join(cfg.StateDir, "proposals.jsonl")
	if cfg.ProposalsPath != wantProposalsPath {
		t.Errorf("ProposalsPath = %q, want %q", cfg.ProposalsPath, wantProposalsPath)
	}
	if cfg.ReconcileInterval != 0 {
		t.Errorf("ReconcileInterval = %v, want off by default", cfg.ReconcileInterval)
	}
	if cfg.LLM.StructuredOutput != "json_object" {
		t.Errorf("LLM.StructuredOutput = %q, want json_object", cfg.LLM.StructuredOutput)
	}
	if cfg.LLM.Enabled() {
		t.Error("LLM.Enabled = true, want false by default")
	}
	if cfg.CalDAV.Enabled() {
		t.Error("CalDAV.Enabled = true, want false by default")
	}
	if cfg.CalDAV.URL != "https://caldav.fastmail.com" {
		t.Errorf("CalDAV.URL = %q, want https://caldav.fastmail.com", cfg.CalDAV.URL)
	}
	if cfg.CalendarName != "Supernote" {
		t.Errorf("CalendarName = %q, want Supernote", cfg.CalendarName)
	}
	if cfg.TaskListName != "Supernote Tasks" {
		t.Errorf("TaskListName = %q, want Supernote Tasks", cfg.TaskListName)
	}
	if cfg.Timezone != "Australia/Sydney" {
		t.Errorf("Timezone = %q, want Australia/Sydney", cfg.Timezone)
	}
	if cfg.Loc == nil || cfg.Loc.String() != "Australia/Sydney" {
		t.Errorf("Loc = %v, want Australia/Sydney", cfg.Loc)
	}
	if cfg.MinConfidence != 0.7 {
		t.Errorf("MinConfidence = %v, want 0.7", cfg.MinConfidence)
	}
	if cfg.TaskSyncInterval != 2*time.Minute {
		t.Errorf("TaskSyncInterval = %v, want 2m", cfg.TaskSyncInterval)
	}
	if len(cfg.Webhooks.Subscribers) != 0 {
		t.Errorf("Webhooks.Subscribers = %v, want none", cfg.Webhooks.Subscribers)
	}
	if cfg.API.Enabled() {
		t.Error("API.Enabled = true, want false by default")
	}
}

func TestLoadWebhookSubscribers(t *testing.T) {
	env := validEnv(t)
	dir := t.TempDir()
	urlPath := filepath.Join(dir, "amp-url")
	secretPath := filepath.Join(dir, "amp-secret")
	if err := os.WriteFile(urlPath, []byte(" https://amp.example.invalid/webhook/token \n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(secretPath, []byte(" webhook-signing-secret \n"), 0o600); err != nil {
		t.Fatal(err)
	}
	env[EnvWebhookSubscribers] = "amp,backup-1"
	env[webhookSubscriberEnv("amp", "URL_FILE")] = urlPath
	env[webhookSubscriberEnv("amp", "SECRET_FILE")] = secretPath
	env[webhookSubscriberEnv("backup-1", "URL_FILE")] = urlPath
	env[webhookSubscriberEnv("backup-1", "SECRET_FILE")] = secretPath

	cfg, err := loadEnv(env)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if len(cfg.Webhooks.Subscribers) != 2 {
		t.Fatalf("subscribers = %v, want two", cfg.Webhooks.Subscribers)
	}
	if cfg.Webhooks.Subscribers[0].Name != "amp" ||
		cfg.Webhooks.Subscribers[0].URL != "https://amp.example.invalid/webhook/token" ||
		string(cfg.Webhooks.Subscribers[0].Secret) != "webhook-signing-secret" {
		t.Fatalf("amp subscriber = %+v", cfg.Webhooks.Subscribers[0])
	}
	if cfg.Webhooks.Subscribers[1].Name != "backup-1" {
		t.Fatalf("second subscriber = %+v", cfg.Webhooks.Subscribers[1])
	}
}

// TestLoadWebhookSubscriberEvents checks the per-subscriber event filter: an
// unset variable leaves the subscriber unfiltered, and a comma-separated value
// is parsed with surrounding whitespace removed.
func TestLoadWebhookSubscriberEvents(t *testing.T) {
	env := validEnv(t)
	dir := t.TempDir()
	urlPath := filepath.Join(dir, "url")
	secretPath := filepath.Join(dir, "secret")
	if err := os.WriteFile(urlPath, []byte("https://hooks.example.invalid/webhook"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(secretPath, []byte("signing-secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	env[EnvWebhookSubscribers] = "amp,reviewer"
	for _, name := range []string{"amp", "reviewer"} {
		env[webhookSubscriberEnv(name, "URL_FILE")] = urlPath
		env[webhookSubscriberEnv(name, "SECRET_FILE")] = secretPath
	}
	env[webhookSubscriberEnv("reviewer", "EVENTS")] = " review.decided , request.created "

	cfg, err := loadEnv(env)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if len(cfg.Webhooks.Subscribers) != 2 {
		t.Fatalf("subscribers = %v, want two", cfg.Webhooks.Subscribers)
	}
	if cfg.Webhooks.Subscribers[0].Events != nil {
		t.Errorf("amp events = %v, want no filter", cfg.Webhooks.Subscribers[0].Events)
	}
	if !slices.Equal(cfg.Webhooks.Subscribers[1].Events, []string{"review.decided", "request.created"}) {
		t.Errorf("reviewer events = %v, want [review.decided request.created]", cfg.Webhooks.Subscribers[1].Events)
	}
}

// TestLoadRejectsInvalidWebhookEvents checks that a filter naming an unknown
// event type, or one that lists no type at all, stops startup with an error
// naming the subscriber's environment variable.
func TestLoadRejectsInvalidWebhookEvents(t *testing.T) {
	tests := []struct {
		name  string
		value string
		want  string
	}{
		{name: "unknown type", value: "review.archived", want: "review.archived"},
		{name: "no types", value: " , , ", want: "at least one"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			env := validEnv(t)
			dir := t.TempDir()
			urlPath := filepath.Join(dir, "url")
			secretPath := filepath.Join(dir, "secret")
			if err := os.WriteFile(urlPath, []byte("https://hooks.example.invalid/webhook"), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(secretPath, []byte("signing-secret"), 0o600); err != nil {
				t.Fatal(err)
			}
			eventsEnv := webhookSubscriberEnv("amp", "EVENTS")
			env[EnvWebhookSubscribers] = "amp"
			env[webhookSubscriberEnv("amp", "URL_FILE")] = urlPath
			env[webhookSubscriberEnv("amp", "SECRET_FILE")] = secretPath
			env[eventsEnv] = tt.value

			_, err := loadEnv(env)
			if err == nil {
				t.Fatalf("Load accepted %s=%q", eventsEnv, tt.value)
			}
			if !strings.Contains(err.Error(), eventsEnv) {
				t.Fatalf("error %q does not name %s", err, eventsEnv)
			}
			if !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("error %q does not mention %q", err, tt.want)
			}
		})
	}
}

func TestLoadRejectsInvalidWebhookSubscribers(t *testing.T) {
	tests := []struct {
		name  string
		names string
		url   string
	}{
		{name: "invalid name", names: "amp.one"},
		{name: "normalized collision", names: "a-b,a_b"},
		{name: "missing URL", names: "amp"},
		{name: "non-http URL", names: "amp", url: "file:///tmp/webhook"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			env := validEnv(t)
			urlPath := filepath.Join(t.TempDir(), "url")
			urlValue := tt.url
			if urlValue == "" {
				urlValue = "https://amp.example.invalid/webhook"
			}
			if err := os.WriteFile(urlPath, []byte(urlValue), 0o600); err != nil {
				t.Fatal(err)
			}
			env[EnvWebhookSubscribers] = tt.names
			if tt.name != "missing URL" && tt.name != "invalid name" && tt.name != "normalized collision" {
				env[webhookSubscriberEnv("amp", "URL_FILE")] = urlPath
				secretPath := filepath.Join(t.TempDir(), "secret")
				if err := os.WriteFile(secretPath, []byte("secret"), 0o600); err != nil {
					t.Fatal(err)
				}
				env[webhookSubscriberEnv("amp", "SECRET_FILE")] = secretPath
			}
			_, err := loadEnv(env)
			if err == nil {
				t.Fatalf("Load accepted webhook subscribers %q", tt.names)
			}
		})
	}
}

func TestLoadAPIConfig(t *testing.T) {
	env := validEnv(t)
	dir := t.TempDir()
	devicePath := filepath.Join(dir, "device-token")
	agentPath := filepath.Join(dir, "agent-token")
	if err := os.WriteFile(devicePath, []byte(" device-token \n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(agentPath, []byte(" agent-token \n"), 0o600); err != nil {
		t.Fatal(err)
	}
	env[EnvAPIListen] = "127.0.0.1:18091"
	env[EnvAPIDomain] = "supernote-bridge.example.invalid"
	env[EnvAPIDeviceTokenFile] = devicePath
	env[EnvAPIAgentTokenFile] = agentPath

	cfg, err := loadEnv(env)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if !cfg.API.Enabled() || cfg.API.Listen != "127.0.0.1:18091" {
		t.Fatalf("API = %+v, want enabled on loopback", cfg.API)
	}
	if string(cfg.API.DeviceToken) != "device-token" || string(cfg.API.AgentToken) != "agent-token" {
		t.Fatalf("API tokens = %q/%q, want trimmed distinct tokens", cfg.API.DeviceToken, cfg.API.AgentToken)
	}
	if cfg.API.Domain != "supernote-bridge.example.invalid" {
		t.Fatalf("API.Domain = %q", cfg.API.Domain)
	}
}

func TestLoadRejectsAPITokenProblems(t *testing.T) {
	tests := []struct {
		name        string
		device      string
		agent       string
		wantMissing string
	}{
		{name: "missing device file", agent: "agent-token", wantMissing: EnvAPIDeviceTokenFile},
		{name: "missing agent file", device: "device-token", wantMissing: EnvAPIAgentTokenFile},
		{name: "same token", device: "same-token", agent: "same-token"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			env := validEnv(t)
			dir := t.TempDir()
			env[EnvAPIListen] = "127.0.0.1:18091"
			writeToken := func(name, value string) string {
				path := filepath.Join(dir, name)
				if err := os.WriteFile(path, []byte(value), 0o600); err != nil {
					t.Fatal(err)
				}
				return path
			}
			if tt.device != "" {
				env[EnvAPIDeviceTokenFile] = writeToken("device", tt.device)
			}
			if tt.agent != "" {
				env[EnvAPIAgentTokenFile] = writeToken("agent", tt.agent)
			}
			_, err := loadEnv(env)
			if err == nil {
				t.Fatal("Load accepted invalid API token configuration")
			}
			if tt.wantMissing != "" && !strings.Contains(err.Error(), tt.wantMissing) {
				t.Fatalf("error = %v, want one naming %s", err, tt.wantMissing)
			}
		})
	}
}

func TestLoadRequiresEachVariable(t *testing.T) {
	for _, name := range []string{
		EnvListen,
		EnvStateDir,
		EnvOPCMCPURL,
		EnvOPCAPIKeyFile,
		EnvWebhookSecretFile,
	} {
		t.Run(name, func(t *testing.T) {
			env := validEnv(t)
			delete(env, name)
			_, err := loadEnv(env)
			if err == nil {
				t.Fatalf("Load succeeded without %s", name)
			}
			if !strings.Contains(err.Error(), name) {
				t.Fatalf("error %q does not name %s", err, name)
			}
		})
	}
}

func TestLoadOptionalValues(t *testing.T) {
	env := validEnv(t)
	dir := t.TempDir()
	llmKeyPath := filepath.Join(dir, "llm-key")
	caldavPasswordPath := filepath.Join(dir, "caldav-password")
	if err := os.WriteFile(llmKeyPath, []byte(" llm-key\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(caldavPasswordPath, []byte("\tcaldav-password \n"), 0o600); err != nil {
		t.Fatal(err)
	}
	env[EnvWatchPrefixes] = " /NOTE/Note/ , /WORK ,, "
	env[EnvExcludePaths] = " /NOTE/Note/Archive/ , /NOTE/Note/OLD.note "
	env[EnvReconcileInterval] = "90s"
	env[EnvLLMBaseURL] = "http://127.0.0.1:11434/v1"
	env[EnvLLMModel] = "local-model"
	env[EnvLLMAPIKeyFile] = llmKeyPath
	env[EnvLLMStructuredOutput] = "json_schema"
	env[EnvCalDAVUser] = "owner@example.com"
	env[EnvCalDAVPasswordFile] = caldavPasswordPath
	env[EnvCalDAVURL] = "https://caldav.example.com"
	env[EnvCalendarName] = "Calendar"
	env[EnvTaskListName] = "Tasks"
	env[EnvTimezone] = "Europe/London"
	env[EnvMinConfidence] = "0.9"
	env[EnvTaskSyncInterval] = "15m"

	cfg, err := loadEnv(env)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}

	if !slices.Equal(cfg.WatchPrefixes, []string{"/NOTE/Note", "/WORK"}) {
		t.Errorf("WatchPrefixes = %v, want [/NOTE/Note /WORK]", cfg.WatchPrefixes)
	}
	if !slices.Equal(cfg.ExcludePaths, []string{"/NOTE/Note/Archive", "/NOTE/Note/OLD.note"}) {
		t.Errorf("ExcludePaths = %v, want normalized paths", cfg.ExcludePaths)
	}
	if cfg.ReconcileInterval != 90*time.Second {
		t.Errorf("ReconcileInterval = %v, want 90s", cfg.ReconcileInterval)
	}
	if cfg.LLM.BaseURL != env[EnvLLMBaseURL] {
		t.Errorf("LLM.BaseURL = %q, want %q", cfg.LLM.BaseURL, env[EnvLLMBaseURL])
	}
	if cfg.LLM.Model != env[EnvLLMModel] {
		t.Errorf("LLM.Model = %q, want %q", cfg.LLM.Model, env[EnvLLMModel])
	}
	if cfg.LLM.APIKeyFile != env[EnvLLMAPIKeyFile] {
		t.Errorf("LLM.APIKeyFile = %q, want %q", cfg.LLM.APIKeyFile, env[EnvLLMAPIKeyFile])
	}
	if cfg.LLM.StructuredOutput != "json_schema" {
		t.Errorf("LLM.StructuredOutput = %q, want json_schema", cfg.LLM.StructuredOutput)
	}
	if cfg.LLM.APIKey != "llm-key" {
		t.Errorf("LLM.APIKey = %q, want trimmed llm-key", cfg.LLM.APIKey)
	}
	if !cfg.CalDAV.Enabled() {
		t.Error("CalDAV.Enabled = false, want true")
	}
	if cfg.CalDAV.URL != env[EnvCalDAVURL] {
		t.Errorf("CalDAV.URL = %q, want %q", cfg.CalDAV.URL, env[EnvCalDAVURL])
	}
	if cfg.CalDAV.User != env[EnvCalDAVUser] {
		t.Errorf("CalDAV.User = %q, want %q", cfg.CalDAV.User, env[EnvCalDAVUser])
	}
	if cfg.CalDAV.Password != "caldav-password" {
		t.Errorf("CalDAV.Password = %q, want trimmed caldav-password", cfg.CalDAV.Password)
	}
	if cfg.CalendarName != "Calendar" || cfg.TaskListName != "Tasks" {
		t.Errorf("calendar/task list = %q/%q, want Calendar/Tasks", cfg.CalendarName, cfg.TaskListName)
	}
	if cfg.Timezone != "Europe/London" || cfg.Loc.String() != "Europe/London" {
		t.Errorf("timezone = %q/%v, want Europe/London", cfg.Timezone, cfg.Loc)
	}
	if cfg.MinConfidence != 0.9 {
		t.Errorf("MinConfidence = %v, want 0.9", cfg.MinConfidence)
	}
	if cfg.TaskSyncInterval != 15*time.Minute {
		t.Errorf("TaskSyncInterval = %v, want 15m", cfg.TaskSyncInterval)
	}
}

func TestLoadRejectsInvalidValues(t *testing.T) {
	tests := []struct {
		name  string
		key   string
		value string
	}{
		{name: "structured output", key: EnvLLMStructuredOutput, value: "yaml"},
		{name: "removed dry run setting", key: EnvDryRun, value: "false"},
		{name: "reconcile interval", key: EnvReconcileInterval, value: "soon"},
		{name: "zero reconcile interval", key: EnvReconcileInterval, value: "0s"},
		{name: "watched folders with no paths", key: EnvWatchPrefixes, value: " , , "},
		{name: "timezone", key: EnvTimezone, value: "Mars/Olympus_Mons"},
		{name: "min confidence not a number", key: EnvMinConfidence, value: "high"},
		{name: "min confidence zero", key: EnvMinConfidence, value: "0"},
		{name: "min confidence above one", key: EnvMinConfidence, value: "1.1"},
		{name: "min confidence NaN", key: EnvMinConfidence, value: "NaN"},
		{name: "task sync interval", key: EnvTaskSyncInterval, value: "later"},
		{name: "negative task sync interval", key: EnvTaskSyncInterval, value: "-2m"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			env := validEnv(t)
			env[tt.key] = tt.value
			_, err := loadEnv(env)
			if err == nil {
				t.Fatalf("Load accepted %s=%q", tt.key, tt.value)
			}
			if !strings.Contains(err.Error(), tt.key) {
				t.Fatalf("error %q does not name %s", err, tt.key)
			}
		})
	}
}

func TestLoadCalDAVRequiresPasswordFileWhenUserIsSet(t *testing.T) {
	env := validEnv(t)
	env[EnvCalDAVUser] = "owner@example.com"
	_, err := loadEnv(env)
	if err == nil || !strings.Contains(err.Error(), EnvCalDAVPasswordFile) {
		t.Fatalf("error = %v, want one naming %s", err, EnvCalDAVPasswordFile)
	}
}

func TestLoadCalDAVIgnoresPasswordFileWithoutUser(t *testing.T) {
	env := validEnv(t)
	env[EnvCalDAVPasswordFile] = filepath.Join(t.TempDir(), "missing")
	cfg, err := loadEnv(env)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.CalDAV.Enabled() {
		t.Error("CalDAV.Enabled = true, want false without a user")
	}
}

func TestLoadLLMRequiresModelWhenBaseURLIsSet(t *testing.T) {
	env := validEnv(t)
	env[EnvLLMBaseURL] = "http://127.0.0.1:11434/v1"
	_, err := loadEnv(env)
	if err == nil || !strings.Contains(err.Error(), EnvLLMModel) {
		t.Fatalf("error = %v, want one naming %s", err, EnvLLMModel)
	}
}

func TestLoadLLMAllowsKeylessEndpoint(t *testing.T) {
	env := validEnv(t)
	env[EnvLLMBaseURL] = "http://127.0.0.1:11434/v1"
	env[EnvLLMModel] = "local-model"
	cfg, err := loadEnv(env)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.LLM.APIKey != "" {
		t.Errorf("LLM.APIKey = %q, want empty", cfg.LLM.APIKey)
	}
}

func TestLoadLLMRejectsUnreadableKeyFile(t *testing.T) {
	env := validEnv(t)
	env[EnvLLMBaseURL] = "https://example.com/v1"
	env[EnvLLMModel] = "model"
	env[EnvLLMAPIKeyFile] = filepath.Join(t.TempDir(), "missing")
	_, err := loadEnv(env)
	if err == nil || !strings.Contains(err.Error(), EnvLLMAPIKeyFile) {
		t.Fatalf("error = %v, want one naming %s", err, EnvLLMAPIKeyFile)
	}
}

func TestLoadAllowsDisabledTaskSync(t *testing.T) {
	env := validEnv(t)
	env[EnvTaskSyncInterval] = "0"
	cfg, err := loadEnv(env)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.TaskSyncInterval != 0 {
		t.Errorf("TaskSyncInterval = %v, want 0", cfg.TaskSyncInterval)
	}
}

func TestLoadRejectsUnreadableOrEmptySecretFile(t *testing.T) {
	t.Run("missing file", func(t *testing.T) {
		env := validEnv(t)
		env[EnvWebhookSecretFile] = filepath.Join(t.TempDir(), "missing")
		_, err := loadEnv(env)
		if err == nil || !strings.Contains(err.Error(), EnvWebhookSecretFile) {
			t.Fatalf("error = %v, want one naming %s", err, EnvWebhookSecretFile)
		}
	})

	t.Run("empty file", func(t *testing.T) {
		env := validEnv(t)
		path := filepath.Join(t.TempDir(), "empty")
		if err := os.WriteFile(path, []byte(" \n\t"), 0o600); err != nil {
			t.Fatal(err)
		}
		env[EnvWebhookSecretFile] = path
		_, err := loadEnv(env)
		if err == nil || !strings.Contains(err.Error(), "empty") {
			t.Fatalf("error = %v, want an empty-file error", err)
		}
	})
}
