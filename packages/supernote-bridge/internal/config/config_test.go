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
	if !slices.Equal(cfg.Notebooks, []string{"DAILY.note"}) {
		t.Errorf("Notebooks = %v, want [DAILY.note]", cfg.Notebooks)
	}
	if !cfg.DryRun {
		t.Error("DryRun = false, want true by default")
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
	if cfg.OutboxDir != "/NOTE" || cfg.OutboxFileName != "Supernote Bridge.note" {
		t.Errorf("Outbox = %q/%q, want /NOTE/Supernote Bridge.note", cfg.OutboxDir, cfg.OutboxFileName)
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
	env[EnvNotebooks] = " DAILY.note , Journal.note,, "
	env[EnvDryRun] = "false"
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
	env[EnvOutbox] = "/Notes/Outbox.note"

	cfg, err := loadEnv(env)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}

	if !slices.Equal(cfg.Notebooks, []string{"DAILY.note", "Journal.note"}) {
		t.Errorf("Notebooks = %v, want [DAILY.note Journal.note]", cfg.Notebooks)
	}
	if cfg.DryRun {
		t.Error("DryRun = true, want false")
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
	if cfg.OutboxDir != "/Notes" || cfg.OutboxFileName != "Outbox.note" {
		t.Errorf("Outbox = %q/%q, want /Notes/Outbox.note", cfg.OutboxDir, cfg.OutboxFileName)
	}
}

func TestLoadRejectsInvalidValues(t *testing.T) {
	tests := []struct {
		name  string
		key   string
		value string
	}{
		{name: "structured output", key: EnvLLMStructuredOutput, value: "yaml"},
		{name: "dry run", key: EnvDryRun, value: "sometimes"},
		{name: "reconcile interval", key: EnvReconcileInterval, value: "soon"},
		{name: "zero reconcile interval", key: EnvReconcileInterval, value: "0s"},
		{name: "notebooks with no names", key: EnvNotebooks, value: " , , "},
		{name: "timezone", key: EnvTimezone, value: "Mars/Olympus_Mons"},
		{name: "min confidence not a number", key: EnvMinConfidence, value: "high"},
		{name: "min confidence zero", key: EnvMinConfidence, value: "0"},
		{name: "min confidence above one", key: EnvMinConfidence, value: "1.1"},
		{name: "min confidence NaN", key: EnvMinConfidence, value: "NaN"},
		{name: "task sync interval", key: EnvTaskSyncInterval, value: "later"},
		{name: "negative task sync interval", key: EnvTaskSyncInterval, value: "-2m"},
		{name: "relative outbox", key: EnvOutbox, value: "NOTE/outbox.note"},
		{name: "outbox without file", key: EnvOutbox, value: "/NOTE/"},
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
