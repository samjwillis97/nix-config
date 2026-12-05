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
	env[EnvNotebooks] = " DAILY.note , Journal.note,, "
	env[EnvDryRun] = "false"
	env[EnvReconcileInterval] = "90s"
	env[EnvLLMBaseURL] = "http://127.0.0.1:11434/v1"
	env[EnvLLMModel] = "local-model"
	env[EnvLLMAPIKeyFile] = "/run/secrets/llm-key"
	env[EnvLLMStructuredOutput] = "json_schema"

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
