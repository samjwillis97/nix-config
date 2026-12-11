{ pkgs, ... }:

# End-to-end check for the Open Private Cloud -> supernote-bridge webhook path.
#
# This test runs the patched ghcr.io/allenporter/supernote image from
# packages/supernote-opc-image (the image teeny deploys) and the real
# packages/supernote-bridge binary in one VM. It declares the OPC container
# directly instead of importing nixos-modules/supernote-opc: that module needs
# SOPS secrets, and its own config.yaml rendering is covered by evaluation
# checks elsewhere. This test covers the network and protocol path only:
# Podman container -> host bridge, OPC's webhook URL policy, HMAC signature
# compatibility, and the webhook user resolved at server start.
#
# Facts this test pins down:
#   (a) The Podman default network gateway is 10.88.0.1, the address the module
#       documents and the webhook URL uses.
#   (b) OPC accepts a private (RFC1918) webhook URL; this path has no SSRF
#       filter that refuses private or loopback targets.
#   (c) OPC's X-Supernote-Signature HMAC-SHA256 is accepted by the bridge, and
#       a wrong signature is rejected with 401.
#   (d) OPC resolves the endpoint's user at server startup. If the user does
#       not exist yet, it logs a warning and leaves the endpoint inactive until
#       the server restarts; a restart after registration activates it.
#   (e) The patched image serializes the login challenge timestamp as a JSON
#       int (int64 per the API spec), and logins echoing it as an int or as a
#       string both succeed.

let
  # The patched image teeny deploys: pinned upstream v0.30.0 plus the layer
  # that serializes the login challenge timestamp as an int64.
  opcImage = pkgs.callPackage ../../packages/supernote-opc-image { };
  opcImageRef = opcImage.passthru.ref;

  dataDir = "/var/lib/supernote-opc";
  adminEmail = "admin@example.invalid";
  adminPassword = "bridge-test-password";
  webhookSecret = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

  # Mirrors the base config nixos-modules/supernote-opc writes, plus the
  # webhook endpoint the module renders from SOPS. The URL is the Podman
  # gateway address the module documents; the test asserts that address below.
  opcConfig = pkgs.writeText "supernote-opc-test-config.yaml" ''
    proxy_mode: relaxed
    trusted_proxies:
      - 127.0.0.1
      - "::1"
    mcp_enabled: true
    mcp_port: 8081
    webhooks:
      enabled: true
      endpoints:
        - url: "http://10.88.0.1:18090/webhook"
          user: "${adminEmail}"
          secret: "${webhookSecret}"
          events:
            - "note.*"
            - "file.*"
  '';

  bridge = pkgs.callPackage ../../packages/supernote-bridge { };
  bridgeApiKey = pkgs.writeText "supernote-bridge-test-api-key" "unused-in-this-test";
  bridgeWebhookSecret = pkgs.writeText "supernote-bridge-test-webhook-secret" webhookSecret;

  # Registers the admin account and uploads a raw file through OPC's HTTP API.
  # Registration takes the md5 hex of the password; login is the server's
  # challenge-response flow: SHA256(md5(password) + randomCode). The upload
  # emits file.created, which needs no AI provider.
  opcClientSource = pkgs.writeText "opc-client.py" ''
    import hashlib
    import json
    import sys
    import urllib.request

    BASE = "http://127.0.0.1:19081"
    EMAIL = "${adminEmail}"
    PASSWORD = "${adminPassword}"


    def post(path, payload, token=None):
        request = urllib.request.Request(
            BASE + path,
            data=json.dumps(payload).encode(),
            method="POST",
        )
        request.add_header("Content-Type", "application/json")
        if token:
            request.add_header("x-access-token", token)
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)


    def register():
        return post(
            "/api/user/register",
            {
                "email": EMAIL,
                "password": hashlib.md5(PASSWORD.encode()).hexdigest(),
                "userName": "Bridge Test",
            },
        )


    def login_with_timestamp_form(form):
        # form is "int" or "str": the shape login() uses to echo the challenge
        # timestamp back to /api/official/user/account/login/new.
        post("/api/user/query/token", {})
        challenge = post("/api/official/user/query/random/code", {"account": EMAIL})
        digest = hashlib.sha256(
            (hashlib.md5(PASSWORD.encode()).hexdigest() + challenge["randomCode"]).encode()
        ).hexdigest()
        timestamp = challenge["timestamp"]
        if form == "str":
            timestamp = str(timestamp)
        elif form != "int":
            raise SystemExit(f"unknown timestamp form: {form}")
        response = post(
            "/api/official/user/account/login/new",
            {
                "account": EMAIL,
                "password": digest,
                "timestamp": timestamp,
                "loginMethod": "2",
            },
        )
        if not response.get("token"):
            raise SystemExit(f"login failed: {response}")
        return response["token"]


    def login():
        return login_with_timestamp_form("int")


    def check_timestamp():
        # Regression for the int64 timestamp patch: fetch a fresh challenge
        # straight from POST /api/official/user/query/random/code and assert
        # its timestamp is a JSON int (`type(...) is int` excludes bool, which
        # subclasses int in Python, and excludes str); then log in echoing the
        # timestamp as an int and as a string (the existing clients), and
        # require a token from both.
        post("/api/user/query/token", {})
        challenge = post("/api/official/user/query/random/code", {"account": EMAIL})
        timestamp = challenge["timestamp"]
        if type(timestamp) is not int:
            raise SystemExit(
                f"challenge timestamp is {type(timestamp).__name__} {timestamp!r}, expected int"
            )
        login_with_timestamp_form("int")
        login_with_timestamp_form("str")
        return {"timestamp_type": "int", "int_login": True, "str_login": True}


    def upload(name):
        token = login()
        response = post(
            "/api/extended/files/upload",
            {
                "content": "supernote bridge VM test\n",
                "directory_path": "/INBOX",
                "file_name": name,
                "format": "raw",
            },
            token=token,
        )
        if not response.get("success"):
            raise SystemExit(f"upload failed: {response}")
        return response


    if len(sys.argv) < 2:
        raise SystemExit("usage: opc-client.py register|check-timestamp|upload <name>")
    if sys.argv[1] == "register":
        print(json.dumps(register()))
    elif sys.argv[1] == "check-timestamp":
        print(json.dumps(check_timestamp()))
    elif sys.argv[1] == "upload":
        print(json.dumps(upload(sys.argv[2])))
    else:
        raise SystemExit(f"unknown command: {sys.argv[1]}")
  '';

  opcClient = pkgs.writeShellScriptBin "opc-client" ''
    exec ${pkgs.python3}/bin/python3 ${opcClientSource} "$@"
  '';
in
pkgs.testers.runNixOSTest {
  name = "supernote-bridge-opc";

  nodes.machine = _: {
    networking.hostName = "supernote-opc-test";
    # The container mirrors the module's /etc/localtime bind mount.
    time.timeZone = "UTC";

    virtualisation = {
      memorySize = 4096;
      diskSize = 8192;
      cores = 2;

      # The effective Podman configuration of my.virtualisation.containers
      # with the podman backend, which the real OPC module enables.
      podman = {
        enable = true;
        dockerCompat = true;
        defaultNetwork.settings.dns_enabled = true;
      };
      oci-containers.backend = "podman";

      # Mirrors the real module's container: loopback-only HTTP and MCP
      # ports, the uid 1000 data directory at /data, and config.yaml at
      # /data/config/config.yaml (SUPERNOTE_CONFIG_DIR in the image).
      oci-containers.containers.supernote-opc = {
        image = opcImageRef;
        imageFile = opcImage;
        serviceName = "supernote-opc";
        ports = [
          "127.0.0.1:19081:8080"
          "127.0.0.1:18081:8081"
        ];
        volumes = [
          "${dataDir}:/data"
          "/etc/localtime:/etc/localtime:ro"
        ];
      };
    };

    systemd = {
      tmpfiles.rules = [
        "d ${dataDir} 0750 1000 1000 -"
        "d ${dataDir}/config 0755 1000 1000 -"
      ];

      services.supernote-opc = {
        # Same preStart refresh the real module performs, so config.yaml is
        # in place before the container starts and survives restarts.
        preStart = ''
          ${pkgs.coreutils}/bin/install -Dm 0640 -o 1000 -g 1000 ${opcConfig} ${dataDir}/config/config.yaml
        '';

        # Give the server the same stop grace period as the real module; its
        # SQLite database is reopened by the test's restart step.
        preStop = pkgs.lib.mkForce ''
          podman stop --ignore --time 90 --cidfile=/run/supernote-opc/ctr-id
        '';
        serviceConfig.TimeoutStopSec = pkgs.lib.mkForce "2min";
      };

      # The real packaged bridge, with the unit shape of
      # nixos-modules/supernote-bridge but plain files instead of SOPS. The
      # credentials are the same environment variables the module sets.
      services.supernote-bridge = {
        description = "Supernote Open Private Cloud webhook bridge (VM test)";
        wantedBy = [ "multi-user.target" ];
        wants = [
          "network-online.target"
          "supernote-opc.service"
        ];
        after = [
          "network-online.target"
          "supernote-opc.service"
        ];
        environment = {
          SUPERNOTE_BRIDGE_LISTEN = "0.0.0.0:18090";
          SUPERNOTE_BRIDGE_STATE_DIR = "/var/lib/supernote-bridge";
          SUPERNOTE_BRIDGE_OPC_MCP_URL = "http://127.0.0.1:18081/mcp";
          SUPERNOTE_BRIDGE_OPC_API_KEY_FILE = "%d/opc-api-key";
          SUPERNOTE_BRIDGE_WEBHOOK_SECRET_FILE = "%d/webhook-secret";
        };
        serviceConfig = {
          ExecStart = "${bridge}/bin/supernote-bridge";
          DynamicUser = true;
          StateDirectory = "supernote-bridge";
          StateDirectoryMode = "0700";
          Restart = "on-failure";
          RestartSec = "2s";
          UMask = "0077";
          LoadCredential = [
            "opc-api-key:${bridgeApiKey}"
            "webhook-secret:${bridgeWebhookSecret}"
          ];
          NoNewPrivileges = true;
          PrivateTmp = true;
          ProtectHome = true;
          ProtectSystem = "strict";
          CapabilityBoundingSet = "";
          AmbientCapabilities = "";
          LockPersonality = true;
          ProtectClock = true;
          ProtectControlGroups = true;
          ProtectHostname = true;
          ProtectKernelLogs = true;
          ProtectKernelModules = true;
          ProtectKernelTunables = true;
          RestrictSUIDSGID = true;
          RestrictAddressFamilies = [
            "AF_INET"
            "AF_INET6"
            "AF_UNIX"
          ];
          SystemCallFilter = [ "@system-service" ];
        };
      };
    };

    # The module opens the webhook port only on Podman's bridge, not the LAN.
    networking.firewall.interfaces.podman0.allowedTCPPorts = [ 18090 ];

    environment.systemPackages = [
      pkgs.curl
      pkgs.iproute2
      pkgs.jq
      pkgs.python3
    ];
  };

  testScript = ''
    import time

    machine.start()
    machine.wait_for_unit("supernote-opc.service", timeout=120)
    machine.wait_for_unit("supernote-bridge.service", timeout=30)

    machine.wait_until_succeeds(
        "curl -fsS http://127.0.0.1:19081/api/health",
        timeout=180,
    )
    machine.wait_until_succeeds(
        "curl -fsS http://127.0.0.1:18090/healthz",
        timeout=30,
    )

    # The container must run the patched image ref from
    # packages/supernote-opc-image (the ref my.supernoteOpc deploys by
    # default) as uid 1000: read the image name Podman recorded for the
    # container and the host uid of the container's main process.
    expected_image_ref = "${opcImageRef}"
    container_image = machine.succeed(
        "podman inspect --format '{{.Config.Image}}' supernote-opc"
    ).strip()
    assert container_image == expected_image_ref, (
        f"container image is {container_image}, expected {expected_image_ref}"
    )
    container_pid = machine.succeed(
        "podman inspect --format '{{.State.Pid}}' supernote-opc"
    ).strip()
    process_uid = machine.succeed("ps -o uid= -p " + container_pid).strip()
    assert process_uid == "1000", (
        f"container process uid is {process_uid}, expected 1000"
    )

    # (a) config.yaml points the webhook at the Podman gateway. Fail with the
    # actual address if Podman picked a different subnet, because the module
    # documents and hard-codes 10.88.0.1.
    gateway = machine.succeed(
        "podman network inspect podman | jq -r '.[0].subnets[0].gateway'"
    ).strip()
    assert gateway == "10.88.0.1", (
        f"Podman gateway is {gateway}, but config.yaml points the webhook at "
        "http://10.88.0.1:18090/webhook"
    )
    machine.succeed(
        "grep -F 'http://10.88.0.1:18090/webhook' ${dataDir}/config/config.yaml"
    )

    # The bridge listens on the configured port. The container delivery below
    # proves the wildcard bind: a loopback-only listener would be unreachable
    # from the Podman gateway.
    machine.succeed("ss -ltn | grep -F ':18090'")

    # (b) OPC accepts the private webhook URL and starts the endpoint. A
    # private-address or SSRF refusal would fail startup or drop the endpoint.
    machine.wait_until_succeeds(
        "podman logs supernote-opc 2>&1 "
        "| grep -F 'WebhookService started with 1 endpoint(s).'",
        timeout=60,
    )

    # (d) The endpoint's user does not exist at server start. OPC resolves the
    # user once during startup, logs this warning, and skips the endpoint; it
    # does not retry when the account appears later.
    machine.wait_until_succeeds(
        "podman logs supernote-opc 2>&1 "
        "| grep -F \"Webhook endpoint user '${adminEmail}' not found; skipping endpoint.\"",
        timeout=60,
    )

    # Register the admin account (the password is the md5 hex OPC expects) and
    # upload one file before restarting OPC.
    machine.succeed("${opcClient}/bin/opc-client register")

    # (e) Regression: check-timestamp calls POST
    # /api/official/user/query/random/code directly, asserts the JSON
    # timestamp is an int (not a bool or str), then logs in echoing that
    # timestamp as an int and as a string; both logins must return a token.
    machine.succeed("${opcClient}/bin/opc-client check-timestamp")

    machine.succeed("${opcClient}/bin/opc-client upload before-restart.txt")

    # The endpoint was skipped at startup, so this event must not reach the
    # bridge. Wait long enough for a would-be delivery and its retries.
    time.sleep(10)
    machine.fail(
        "journalctl -u supernote-bridge --no-pager | grep -F 'webhook accepted'"
    )

    # (d) Restarting OPC after registration resolves the user and activates
    # the endpoint. The module must therefore restart OPC after the bootstrap
    # registration (or register the user before OPC starts) for webhooks to
    # work; a running server does not pick up the new user on its own.
    machine.succeed("systemctl restart supernote-opc.service")
    machine.wait_until_succeeds(
        "curl -fsS http://127.0.0.1:19081/api/health",
        timeout=180,
    )

    machine.succeed("${opcClient}/bin/opc-client upload after-restart.txt")

    # (c) The bridge verifies OPC's X-Supernote-Signature HMAC-SHA256 and logs
    # the accepted event. file.created needs no AI provider, so this proves
    # the transport and signature path without Gemini.
    machine.wait_until_succeeds(
        "journalctl -u supernote-bridge --no-pager "
        "| grep -F 'webhook accepted' "
        "| grep -F 'event_type=file.created' "
        "| grep -F 'kicked=false'",
        timeout=60,
    )

    # A syntactically valid but wrong signature is rejected with 401.
    status = machine.succeed(
        "curl -sS -o /dev/null -w '%{http_code}' "
        "-X POST http://127.0.0.1:18090/webhook "
        "-H 'Content-Type: application/json' "
        "-H 'X-Supernote-Signature: sha256=" + "0" * 64 + "' "
        "-d '{\"eventType\":\"file.created\"}'"
    ).strip()
    assert status == "401", f"wrong signature returned HTTP {status}, expected 401"
  '';
}
