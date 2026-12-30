{ pkgs, ... }:

# End-to-end check for the Supernote bridge OpenCode receiver.
#
# The test runs the packaged receiver through the real my.supernoteReceiver
# module. A fake bridge API serves requests and reviews, and a fake OpenCode
# server records the sessions and prompts the receiver creates. The test drives
# deliveries with signed webhooks, including duplicate, closed, foreign-origin,
# pending, missing-session, malformed, and oversized cases.

let
  agentToken = "test-agent-token";
  webhookSecret = "test-webhook-secret";
  openCodePassword = "test-opencode-password";
  sessionDirectory = "/var/lib/test-sessions/workspace";

  openRequestID = "req_test_open";
  closedRequestID = "req_test_closed";
  ownedReviewID = "rev_test_owned";
  foreignReviewID = "rev_test_foreign";
  pendingReviewID = "rev_test_pending";
  missingReviewID = "rev_test_missing";

  requestEventID = "evt_test_request_created";
  closedRequestEventID = "evt_test_request_closed";
  ownedReviewEventID = "evt_test_review_owned";
  foreignReviewEventID = "evt_test_review_foreign";
  pendingReviewEventID = "evt_test_review_pending";
  missingReviewEventID = "evt_test_review_missing";
  ignoredEventID = "evt_test_ignored";

  # Fake bridge API. It serves the request and review bodies the receiver
  # fetches, requires the agent bearer token, and records every call.
  fakeBridge = pkgs.writeText "fake-supernote-bridge.py" ''
    import json
    import os
    import sys
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    STATE = "/var/lib/fake-bridge"
    CALLS = os.path.join(STATE, "calls.jsonl")
    TOKEN = "${agentToken}"
    PORT = 18094

    REQUESTS = {
        "${openRequestID}": {
            "id": "${openRequestID}",
            "device_path": "/storage/emulated/0/Note/DAILY.note",
            "opc_path": "/NOTE/Note/DAILY.note",
            "file_id": "42",
            "scope": "page",
            "page": 2,
            "instruction": "PRIVATE REQUEST INSTRUCTION",
            "status": "open",
        },
        "${closedRequestID}": {
            "id": "${closedRequestID}",
            "device_path": "/storage/emulated/0/Note/DONE.note",
            "opc_path": "/NOTE/Note/DONE.note",
            "file_id": "43",
            "scope": "page",
            "page": 1,
            "instruction": "PRIVATE CLOSED INSTRUCTION",
            "status": "done",
        },
    }

    REVIEWS = {
        "${ownedReviewID}": {
            "id": "${ownedReviewID}",
            "title": "Test review",
            "file_path": "/INBOX/Agent/Test v1.epub",
            "file_id": "77",
            "version": 1,
            "origin": "opencode:session:ses_sn_${openRequestID}",
            "notes": "",
            "status": "approved",
        },
        "${foreignReviewID}": {
            "id": "${foreignReviewID}",
            "title": "Foreign review",
            "file_path": "/INBOX/Agent/Foreign v1.epub",
            "file_id": "78",
            "version": 1,
            "origin": "https://ampcode.com/threads/T-0123456789abcdef",
            "notes": "",
            "status": "approved",
        },
        "${pendingReviewID}": {
            "id": "${pendingReviewID}",
            "title": "Pending review",
            "file_path": "/INBOX/Agent/Pending v1.epub",
            "file_id": "79",
            "version": 1,
            "origin": "opencode:session:ses_sn_${openRequestID}",
            "notes": "",
            "status": "pending",
        },
        "${missingReviewID}": {
            "id": "${missingReviewID}",
            "title": "Missing-session review",
            "file_path": "/INBOX/Agent/Missing v1.epub",
            "file_id": "80",
            "version": 1,
            "origin": "opencode:session:ses_sn_req_unknown",
            "notes": "",
            "status": "approved",
        },
    }


    def record(entry):
        with open(CALLS, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(entry) + "\n")


    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            sys.stderr.write("fake-bridge: " + (fmt % args) + "\n")

        def send_json(self, status, payload):
            body = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.headers.get("Authorization", "") != "Bearer " + TOKEN:
                self.send_json(401, {"error": "unauthorized"})
                return

            parts = self.path.strip("/").split("/")
            if len(parts) == 4 and parts[:2] == ["api", "v1"]:
                kind, item_id = parts[2], parts[3]
                if kind == "requests":
                    record({"kind": "request", "id": item_id})
                    request = REQUESTS.get(item_id)
                    if request is None:
                        self.send_json(404, {"error": "not found"})
                        return
                    self.send_json(200, {"request": request})
                    return
                if kind == "reviews":
                    record({"kind": "review", "id": item_id})
                    review = REVIEWS.get(item_id)
                    if review is None:
                        self.send_json(404, {"error": "not found"})
                        return
                    self.send_json(200, {"review": review})
                    return

            self.send_json(404, {"error": "not found"})


    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
  '';

  # Fake OpenCode server. It requires the Basic auth the receiver sends, keeps
  # the set of created session ids so a prompt to a missing session helps
  # exercise that path, and records every session and prompt body.
  fakeOpenCode = pkgs.writeText "fake-opencode.py" ''
    import base64
    import json
    import os
    import sys
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    STATE = "/var/lib/fake-opencode"
    CALLS = os.path.join(STATE, "calls.jsonl")
    PASSWORD = "${openCodePassword}"
    AUTH = "Basic " + base64.b64encode(("opencode:" + PASSWORD).encode()).decode()
    PORT = 18095
    HTTP_NOT_FOUND = 404

    sessions = set()


    def record(entry):
        with open(CALLS, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(entry) + "\n")


    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            sys.stderr.write("fake-opencode: " + (fmt % args) + "\n")

        def send_json(self, status, payload):
            body = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def read_json(self):
            length = int(self.headers.get("Content-Length", "0"))
            try:
                return json.loads(self.rfile.read(length))
            except json.JSONDecodeError:
                return None

        def do_POST(self):
            if self.headers.get("Authorization", "") != AUTH:
                self.send_json(401, {"error": "unauthorized"})
                return

            body = self.read_json()
            if body is None:
                self.send_json(400, {"error": "invalid json"})
                return

            parts = self.path.strip("/").split("/")
            if parts == ["api", "session"]:
                session_id = body.get("id")
                if not isinstance(session_id, str) or not session_id.startswith("ses"):
                    self.send_json(400, {"error": "invalid session id"})
                    return
                sessions.add(session_id)
                record({"kind": "session", "body": body})
                self.send_json(200, {"data": {"id": session_id}})
                return

            if len(parts) == 4 and parts[:2] == ["api", "session"] and parts[3] == "prompt":
                session_id = parts[2]
                if session_id not in sessions:
                    record({"kind": "missing-session", "id": session_id})
                    self.send_json(HTTP_NOT_FOUND, {"error": "no such session"})
                    return
                record({"kind": "prompt", "session": session_id, "body": body})
                self.send_json(200, {"data": {}})
                return

            self.send_json(HTTP_NOT_FOUND, {"error": "not found"})


    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
  '';

  # Signs and posts deliveries the way the bridge does, plus the negative
  # signature case the receiver must reject.
  webhookClient = pkgs.writeText "fake-supernote-webhook.py" ''
    import argparse
    import hashlib
    import hmac
    import json
    import time
    import urllib.error
    import urllib.request

    SECRET = b"${webhookSecret}"
    URL = "http://127.0.0.1:18093/webhook"


    def post(body, event_id, mode):
        timestamp = str(int(time.time()))
        secret = b"wrong-secret" if mode == "bad-signature" else SECRET
        signature = hmac.new(
            secret, (timestamp + ".").encode() + body, hashlib.sha256
        ).hexdigest()
        headers = {
            "Content-Type": "application/json",
            "X-Supernote-Bridge-Timestamp": timestamp,
            "X-Supernote-Bridge-Signature": "sha256=" + signature,
            "Idempotency-Key": event_id,
        }
        request = urllib.request.Request(URL, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status
        except urllib.error.HTTPError as error:
            return error.code


    def main():
        parser = argparse.ArgumentParser()
        parser.add_argument("--event-id", default="${requestEventID}")
        parser.add_argument("--event-type", default="request.created")
        parser.add_argument("--item-id", default="${openRequestID}")
        parser.add_argument("--item-kind", default="request")
        parser.add_argument("--item-status", default="open")
        parser.add_argument(
            "--mode", default="valid", choices=["valid", "bad-signature"]
        )
        args = parser.parse_args()

        body = json.dumps(
            {
                "id": args.event_id,
                "type": args.event_type,
                "time": "2026-12-08T00:00:00Z",
                "item": {
                    "id": args.item_id,
                    "kind": args.item_kind,
                    "status": args.item_status,
                },
            }
        ).encode()
        print(post(body, args.event_id, args.mode))


    main()
  '';

  # Evaluate a throwaway configuration so a test can count failed assertions
  # for an invalid receiver without evaluating the full test system.
  assertionConfig =
    receiver:
    (import (pkgs.path + "/nixos/lib/eval-config.nix") {
      system = pkgs.stdenv.hostPlatform.system;
      modules = [
        ./default.nix
        { my.supernoteReceiver = receiver; }
      ];
    }).config;

  failedAssertions =
    receiver:
    builtins.length (
      builtins.filter (assertion: !assertion.assertion) (assertionConfig receiver).assertions
    );

  disabledFailures = failedAssertions { enable = false; };

  # An enabled receiver without any required option fails exactly one
  # assertion per required option: bridgeApiUrl, sessionDirectory, and the
  # three credential files.
  requiredOptionFailures = 5;
  enabledFailures = failedAssertions { enable = true; };

  validOptions = {
    enable = true;
    bridgeApiUrl = "https://supernote-bridge.example";
    sessionDirectory = "/var/lib/opencode/workspace";
    webhookSecretFile = "/run/secrets/supernote-receiver/webhook-secret";
    agentTokenFile = "/run/secrets/supernote-receiver/agent-token";
    serverPasswordFile = "/run/secrets/supernote-receiver/opencode-password";
  };
  validFailures = failedAssertions validOptions;

  # A store path holds a secret in a world-readable place, so the module must
  # reject one even though it is an absolute path.
  storePathFailures = failedAssertions (
    validOptions
    // {
      webhookSecretFile = "${pkgs.hello}";
    }
  );
in
# Enabling without the required options must add the five assertions, the
# disabled module must leave the host's assertion set untouched, a complete
# configuration must pass, and a store-path secret must fail exactly once.
assert enabledFailures == disabledFailures + requiredOptionFailures;
assert validFailures == disabledFailures;
assert storePathFailures == disabledFailures + 1;
pkgs.testers.runNixOSTest {
  name = "supernote-receiver";

  nodes.machine =
    { ... }:
    {
      imports = [ ./default.nix ];

      networking.hostName = "machine";

      systemd.tmpfiles.settings."10-supernote-receiver-test" = {
        "/run/secrets/supernote-receiver".d = {
          mode = "0750";
          user = "root";
          group = "root";
        };
        "/run/secrets/supernote-receiver/webhook-secret".f = {
          mode = "0400";
          user = "root";
          group = "root";
          argument = webhookSecret;
        };
        "/run/secrets/supernote-receiver/agent-token".f = {
          mode = "0400";
          user = "root";
          group = "root";
          argument = agentToken;
        };
        "/run/secrets/supernote-receiver/opencode-password".f = {
          mode = "0400";
          user = "root";
          group = "root";
          argument = openCodePassword;
        };
        "${sessionDirectory}".d = {
          mode = "0755";
          user = "root";
          group = "root";
        };
      };

      my.supernoteReceiver = {
        enable = true;
        listenAddress = "127.0.0.1";
        port = 18093;
        bridgeApiUrl = "http://127.0.0.1:18094";
        openCodeUrl = "http://127.0.0.1:18095";
        inherit sessionDirectory;
        model = "test-provider/test-model#medium";
        webhookSecretFile = "/run/secrets/supernote-receiver/webhook-secret";
        agentTokenFile = "/run/secrets/supernote-receiver/agent-token";
        serverPasswordFile = "/run/secrets/supernote-receiver/opencode-password";
      };

      systemd.services = {
        fake-bridge = {
          wantedBy = [ "multi-user.target" ];
          before = [ "supernote-receiver.service" ];
          serviceConfig = {
            Type = "simple";
            StateDirectory = "fake-bridge";
            ExecStart = "${pkgs.python3}/bin/python3 ${fakeBridge}";
            ExecStartPost = "${pkgs.coreutils}/bin/timeout 30 ${pkgs.bash}/bin/bash -c 'until ${pkgs.curl}/bin/curl -s -o /dev/null http://127.0.0.1:18094/; do sleep 0.1; done'";
          };
        };

        fake-opencode = {
          wantedBy = [ "multi-user.target" ];
          before = [ "supernote-receiver.service" ];
          serviceConfig = {
            Type = "simple";
            StateDirectory = "fake-opencode";
            ExecStart = "${pkgs.python3}/bin/python3 ${fakeOpenCode}";
            ExecStartPost = "${pkgs.coreutils}/bin/timeout 30 ${pkgs.bash}/bin/bash -c 'until ${pkgs.curl}/bin/curl -s -o /dev/null http://127.0.0.1:18095/; do sleep 0.1; done'";
          };
        };
      };
    };

  # The disabled module must not define a service, a state directory, or an
  # open port, so importing it on every host is safe.
  nodes.disabled =
    { config, ... }:
    {
      imports = [ ./default.nix ];

      assertions = [
        {
          assertion = !(config.systemd.services ? supernote-receiver);
          message = "The disabled receiver must not define a service.";
        }
        {
          assertion = config.networking.firewall.allowedTCPPorts == [ ];
          message = "The disabled receiver must not open a firewall port.";
        }
      ];
    };

  testScript = ''
    import json
    import shlex
    import time

    RECEIVER = "http://127.0.0.1:18093"
    WEBHOOK = "${pkgs.python3}/bin/python3 ${webhookClient}"
    OPENCODE_CALLS = "/var/lib/fake-opencode/calls.jsonl"
    BRIDGE_CALLS = "/var/lib/fake-bridge/calls.jsonl"
    SESSION_ID = "ses_sn_${openRequestID}"

    def read_calls(path):
        output = machine.succeed("cat " + path + " 2>/dev/null || true")
        return [json.loads(line) for line in output.splitlines() if line.strip()]

    def opencode_calls(kind):
        return [call for call in read_calls(OPENCODE_CALLS) if call["kind"] == kind]

    def wait_until(predicate, message, timeout=30):
        deadline = time.time() + timeout
        while time.time() < deadline:
            if predicate():
                return
            time.sleep(0.2)
        raise AssertionError(message)

    def webhook(mode="valid", event_id="${requestEventID}", event_type="request.created",
                item_id="${openRequestID}", item_kind="request", item_status="open"):
        command = " ".join([
            WEBHOOK,
            "--mode", shlex.quote(mode),
            "--event-id", shlex.quote(event_id),
            "--event-type", shlex.quote(event_type),
            "--item-id", shlex.quote(item_id),
            "--item-kind", shlex.quote(item_kind),
            "--item-status", shlex.quote(item_status),
        ])
        return machine.succeed(command).strip()

    def http_status(path, method="GET"):
        return machine.succeed(
            "${pkgs.curl}/bin/curl -s -o /dev/null -w '%{http_code}' -X "
            + method + " " + RECEIVER + path
        ).strip()

    # The module starts the packaged receiver and it answers health checks on
    # the configured loopback address.
    machine.start()
    machine.wait_for_unit("fake-bridge.service")
    machine.wait_for_unit("fake-opencode.service")
    machine.wait_for_open_port(18094)
    machine.wait_for_open_port(18095)
    machine.wait_for_unit("supernote-receiver.service")
    machine.wait_until_succeeds("curl -fsS " + RECEIVER + "/healthz", timeout=30)
    assert json.loads(machine.succeed("curl -fsS " + RECEIVER + "/healthz")) == {"status": "ok"}

    # Unknown routes are 404 and the webhook route only accepts POST.
    assert http_status("/nope") == "404", http_status("/nope")
    assert http_status("/webhook") == "404", http_status("/webhook")

    # A signed request.created delivery fetches the request, creates the
    # deterministic session, and steers it with the OpenCode request prompt.
    assert webhook() == "200"
    wait_until(lambda: len(opencode_calls("prompt")) == 1, "no prompt was sent")
    sessions = opencode_calls("session")
    assert len(sessions) == 1, sessions
    session = sessions[0]["body"]
    assert session["id"] == SESSION_ID, session
    assert session["location"] == {"directory": "${sessionDirectory}"}, session
    assert session["model"] == {
        "providerID": "test-provider",
        "id": "test-model",
        "variant": "medium",
    }, session
    prompt = opencode_calls("prompt")[0]
    assert prompt["session"] == SESSION_ID, prompt
    assert prompt["body"]["id"] == "msg_sn_${requestEventID}", prompt
    assert prompt["body"]["delivery"] == "steer", prompt
    assert "${openRequestID}" in prompt["body"]["text"], prompt
    assert "opencode:session:" + SESSION_ID in prompt["body"]["text"], prompt
    assert "${agentToken}" not in prompt["body"]["text"], prompt
    assert "${webhookSecret}" not in prompt["body"]["text"], prompt
    assert [call["id"] for call in read_calls(BRIDGE_CALLS) if call.get("kind") == "request"] == ["${openRequestID}"]

    # A completed request is fetched but starts no session.
    assert webhook(event_id="${closedRequestEventID}", item_id="${closedRequestID}", item_status="done") == "200"
    wait_until(
        lambda: len([call for call in read_calls(BRIDGE_CALLS) if call.get("id") == "${closedRequestID}"]) == 1,
        "the closed request was not fetched",
    )
    assert len(opencode_calls("session")) == 1

    # A decided review owned by this receiver is queued into the same session.
    assert webhook(
        event_id="${ownedReviewEventID}",
        event_type="review.decided",
        item_id="${ownedReviewID}",
        item_kind="review",
        item_status="approved",
    ) == "200"
    wait_until(lambda: len(opencode_calls("prompt")) == 2, "the review prompt was not sent")
    review_prompt = opencode_calls("prompt")[1]
    assert review_prompt["session"] == SESSION_ID, review_prompt
    assert review_prompt["body"]["id"] == "msg_sn_${ownedReviewEventID}", review_prompt
    assert review_prompt["body"]["delivery"] == "queue", review_prompt
    assert "${ownedReviewID}" in review_prompt["body"]["text"], review_prompt

    # A decided review from an Amp thread is recorded but not forwarded, and a
    # pending review is not a decision at all.
    assert webhook(
        event_id="${foreignReviewEventID}",
        event_type="review.decided",
        item_id="${foreignReviewID}",
        item_kind="review",
        item_status="approved",
    ) == "200"
    assert webhook(
        event_id="${pendingReviewEventID}",
        event_type="review.decided",
        item_id="${pendingReviewID}",
        item_kind="review",
        item_status="pending",
    ) == "200"
    time.sleep(1)
    assert len(opencode_calls("prompt")) == 2, opencode_calls("prompt")

    # A decision for a session OpenCode no longer has is logged and counts as
    # handled; it must not fail the delivery or send a prompt.
    assert webhook(
        event_id="${missingReviewEventID}",
        event_type="review.decided",
        item_id="${missingReviewID}",
        item_kind="review",
        item_status="approved",
    ) == "200"
    wait_until(lambda: len(opencode_calls("missing-session")) == 1, "the missing session was not probed")
    assert len(opencode_calls("prompt")) == 2, opencode_calls("prompt")

    # A redelivery of the same event is a duplicate: no second session or
    # prompt, including after a restart that reopens the state database.
    assert webhook() == "200"
    machine.succeed("systemctl restart supernote-receiver.service")
    machine.wait_for_unit("supernote-receiver.service")
    machine.wait_until_succeeds("curl -fsS " + RECEIVER + "/healthz", timeout=30)
    assert webhook() == "200"
    time.sleep(1)
    assert len(opencode_calls("session")) == 1, opencode_calls("session")
    assert len(opencode_calls("prompt")) == 2, opencode_calls("prompt")

    # Unknown event types are recorded without fetching anything.
    bridge_calls = len(read_calls(BRIDGE_CALLS))
    assert bridge_calls == 6, read_calls(BRIDGE_CALLS)
    assert webhook(
        event_id="${ignoredEventID}",
        event_type="file.created",
        item_id="file_ignored",
        item_kind="file",
        item_status="created",
    ) == "200"
    time.sleep(1)
    assert len(read_calls(BRIDGE_CALLS)) == bridge_calls, read_calls(BRIDGE_CALLS)

    # A bad signature is not retryable, so it answers 200 without acting.
    assert webhook(mode="bad-signature", event_id="evt_test_bad_signature") == "200"
    time.sleep(1)
    assert len(opencode_calls("session")) == 1
    assert len(opencode_calls("prompt")) == 2

    # A body over the 1 MiB limit is rejected before verification. Curl sends
    # Expect: 100-continue for a large body, so Bun answers 413 before the
    # client finishes writing and curl reports the response rather than a
    # broken pipe.
    machine.succeed("head -c 1049600 /dev/zero | tr '\\0' a > /tmp/oversize-webhook-body")
    oversize_status = machine.succeed(
        "${pkgs.curl}/bin/curl -sS -o /dev/null -w '%{http_code}'"
        " -H 'Content-Type: application/json'"
        " --data-binary @/tmp/oversize-webhook-body " + RECEIVER + "/webhook"
    ).strip()
    assert oversize_status == "413", oversize_status

    # The durable event log lives in the service's state directory.
    machine.succeed("test -s /var/lib/supernote-receiver/webhook-events.sqlite")
    event_count = int(machine.succeed(
        "${pkgs.sqlite}/bin/sqlite3 /var/lib/supernote-receiver/webhook-events.sqlite"
        " 'select count(*) from events'"
    ).strip())
    assert event_count >= 7, event_count

    # The unit is hardened and reads secrets only through systemd credentials.
    hardening = machine.succeed(
        "systemctl show supernote-receiver.service"
        " -p DynamicUser -p ProtectSystem -p NoNewPrivileges -p PrivateTmp"
    )
    assert "DynamicUser=yes" in hardening, hardening
    assert "ProtectSystem=strict" in hardening, hardening
    assert "NoNewPrivileges=yes" in hardening, hardening
    assert "PrivateTmp=yes" in hardening, hardening
    unit = machine.succeed("systemctl cat supernote-receiver.service")
    assert "LoadCredential=webhook-secret:/run/secrets/supernote-receiver/webhook-secret" in unit, unit
    assert "LoadCredential=agent-token:/run/secrets/supernote-receiver/agent-token" in unit, unit
    assert "LoadCredential=opencode-password:/run/secrets/supernote-receiver/opencode-password" in unit, unit
    environment = machine.succeed("systemctl show -p Environment --value supernote-receiver.service")
    assert "SUPERNOTE_RECEIVER_LISTEN_HOST=127.0.0.1" in environment, environment
    assert "SUPERNOTE_RECEIVER_PORT=18093" in environment, environment
    assert "SUPERNOTE_RECEIVER_BRIDGE_API_URL=http://127.0.0.1:18094" in environment, environment
    assert "SUPERNOTE_RECEIVER_OPENCODE_URL=http://127.0.0.1:18095" in environment, environment
    assert "SUPERNOTE_RECEIVER_MODEL=test-provider/test-model#medium" in environment, environment
    for secret in ["${webhookSecret}", "${agentToken}", "${openCodePassword}"]:
        assert secret not in unit, secret
        assert secret not in environment, secret
        assert secret not in machine.succeed(
            "journalctl -u supernote-receiver.service --no-pager -o cat"
        ), secret
    machine.succeed("test -d /var/lib/supernote-receiver")
    state_mode = machine.succeed("stat -Lc %a /var/lib/supernote-receiver").strip()
    assert state_mode == "700", state_mode
    machine.succeed("systemctl is-active --quiet supernote-receiver.service")
  '';
}
