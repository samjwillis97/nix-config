import { describe, expect, test } from "bun:test";
import { ConfigError, loadConfig, ReceiverVariable } from "./config";

const SECRETS: Record<string, string> = {
  "/run/secrets/webhook": "webhook-secret-value\n",
  "/run/secrets/agent": "agent-token-value\n",
  "/run/secrets/opencode": "opencode-password-value\n",
  "/run/secrets/empty": "\n   \n",
};

function readSecret(path: string): string {
  const value = SECRETS[path];
  if (value === undefined) {
    throw new Error(`ENOENT: no such file or directory, open '${path}'`);
  }
  return value;
}

function baseEnvironment(): Record<string, string | undefined> {
  return {
    [ReceiverVariable.StateDirectory]: "/var/lib/supernote-receiver",
    [ReceiverVariable.BridgeApiURL]: "https://bridge.example",
    [ReceiverVariable.WebhookSecretFile]: "/run/secrets/webhook",
    [ReceiverVariable.AgentTokenFile]: "/run/secrets/agent",
    [ReceiverVariable.OpenCodePasswordFile]: "/run/secrets/opencode",
    [ReceiverVariable.SessionDirectory]: "/home/sam/work",
  };
}

function load(overrides: Record<string, string | undefined> = {}) {
  return loadConfig({ ...baseEnvironment(), ...overrides }, readSecret);
}

// Tests environment loading: required variables, defaults, secret files, model
// syntax, and the errors systemd units would surface at startup.
describe("receiver configuration", () => {
  test("applies defaults and trims secret files", () => {
    const config = load();
    expect(config).toEqual({
      listenHost: "127.0.0.1",
      port: 18093,
      stateDirectory: "/var/lib/supernote-receiver",
      bridgeApiURL: "https://bridge.example",
      webhookSecret: "webhook-secret-value",
      agentToken: "agent-token-value",
      openCodeURL: "http://127.0.0.1:4096",
      openCodePassword: "opencode-password-value",
      sessionDirectory: "/home/sam/work",
      model: null,
    });
  });

  test("reads explicit host, port, OpenCode URL, and model selections", () => {
    const config = load({
      [ReceiverVariable.ListenHost]: "0.0.0.0",
      [ReceiverVariable.Port]: "18094",
      [ReceiverVariable.OpenCodeURL]: "http://127.0.0.1:5000/",
      [ReceiverVariable.BridgeApiURL]: "https://bridge.example/",
      [ReceiverVariable.Model]: "claude-agent/opus#medium",
    });
    expect(config.listenHost).toBe("0.0.0.0");
    expect(config.port).toBe(18094);
    expect(config.openCodeURL).toBe("http://127.0.0.1:5000");
    expect(config.bridgeApiURL).toBe("https://bridge.example");
    expect(config.model).toEqual({
      providerID: "claude-agent",
      id: "opus",
      variant: "medium",
    });
    expect(load({ [ReceiverVariable.Model]: "provider/model" }).model).toEqual({
      providerID: "provider",
      id: "model",
    });
  });

  test("requires every mandatory variable and a non-empty secret", () => {
    for (const name of [
      ReceiverVariable.StateDirectory,
      ReceiverVariable.BridgeApiURL,
      ReceiverVariable.WebhookSecretFile,
      ReceiverVariable.AgentTokenFile,
      ReceiverVariable.OpenCodePasswordFile,
      ReceiverVariable.SessionDirectory,
    ]) {
      expect(() => load({ [name]: undefined })).toThrow(name);
    }
    expect(() =>
      load({ [ReceiverVariable.WebhookSecretFile]: "/run/secrets/empty" }),
    ).toThrow(ConfigError);
  });

  test("rejects malformed URLs, ports, directories, and model strings", () => {
    expect(() =>
      load({ [ReceiverVariable.BridgeApiURL]: "ftp://bridge.example" }),
    ).toThrow(ReceiverVariable.BridgeApiURL);
    expect(() =>
      load({ [ReceiverVariable.BridgeApiURL]: "not a url" }),
    ).toThrow(ReceiverVariable.BridgeApiURL);
    expect(() => load({ [ReceiverVariable.Port]: "port" })).toThrow(
      ReceiverVariable.Port,
    );
    expect(() => load({ [ReceiverVariable.Port]: "65536" })).toThrow(
      ReceiverVariable.Port,
    );
    expect(() =>
      load({ [ReceiverVariable.SessionDirectory]: "relative/path" }),
    ).toThrow(ReceiverVariable.SessionDirectory);

    for (const model of [
      "provider",
      "provider/",
      "/model",
      "provider/model/extra",
      "provider/model#",
      "provider/model#a#b",
      "provider model/x",
    ]) {
      expect(() => load({ [ReceiverVariable.Model]: model })).toThrow(
        ReceiverVariable.Model,
      );
    }
  });

  test("reports a missing secret file by variable and keeps secrets out of the message", () => {
    expect(() =>
      load({ [ReceiverVariable.AgentTokenFile]: "/run/secrets/missing" }),
    ).toThrow(ReceiverVariable.AgentTokenFile);
    try {
      load({ [ReceiverVariable.AgentTokenFile]: "/run/secrets/missing" });
    } catch (error) {
      expect(String(error)).not.toContain("agent-token-value");
    }
  });
});
