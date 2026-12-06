{
  pkgs,
}:

# End-to-end check for the Supernote OPC webhook bridge.
#
# The test runs the packaged bridge through the real my.supernoteBridge module
# against a stub OPC MCP server. The stub speaks Streamable HTTP at /mcp the
# way internal/opc/mcp.go expects, and its event log is rewritten from the test
# script so catch-up, cursor persistence, and expired-token recovery can be
# driven without a real Open Private Cloud container.

let
  webhookSecret = "test-webhook-secret";
  opcApiKey = "test-opc-api-key";

  # The module only reads config.sops.secrets.<name>.path, so a stand-in
  # option with plain files replaces sops-nix. The real sops module needs an
  # encrypted file at evaluation time, which would be import from derivation
  # and fails the flake-wide evaluation check in CI.
  fakeSops =
    { lib, ... }:
    {
      options.sops.secrets = lib.mkOption {
        default = { };
        type = lib.types.attrsOf (
          lib.types.submodule (
            { name, ... }:
            {
              options.path = lib.mkOption {
                type = lib.types.str;
                default = "/run/secrets/${name}";
              };
            }
          )
        );
      };
    };

  noteEvent = seq: {
    seq = toString seq;
    timestamp = 1754321400000 + seq;
    eventType = "note.processing_completed";
    actor = "system:processor";
    entityType = "file";
    entityId = toString seq;
    relatedFileId = toString seq;
    payload = {
      file_id = toString seq;
      file_path = "NOTE/Note/DAILY.note";
    };
  };

  # Preloaded before the bridge's first start: an empty cursor must
  # fast-forward past these instead of processing them.
  initialEvents = pkgs.writeText "stub-opc-initial-events.json" (
    builtins.toJSON {
      events = [
        (noteEvent 1)
        (noteEvent 2)
        (noteEvent 3)
      ];
      nextSyncToken = "v1:3";
      hasMore = false;
    }
  );

  # Stub OPC MCP server. It records every list_events call in
  # /var/lib/stub-opc/requests.log and serves the event log from
  # /var/lib/stub-opc/events.json, which the test rewrites between steps.
  # /var/lib/stub-opc/expire-next makes the next token-bearing list_events
  # call return OPC's success:false / errorCode:"410" result once.
  stubOpc = pkgs.writeText "stub-opc-mcp.py" ''
    import json
    import os
    import shutil
    import sys
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    STATE_DIR = "/var/lib/stub-opc"
    CONTROL_FILE = os.path.join(STATE_DIR, "events.json")
    REQUESTS_FILE = os.path.join(STATE_DIR, "requests.log")
    EXPIRE_MARKER = os.path.join(STATE_DIR, "expire-next")
    INITIAL_EVENTS = os.environ.get("STUB_INITIAL_EVENTS", "")
    API_KEY = "${opcApiKey}"
    PORT = 18081

    sessions = set()
    next_session = 0


    def record(entry):
        with open(REQUESTS_FILE, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(entry) + "\n")


    def load_control():
        with open(CONTROL_FILE, encoding="utf-8") as handle:
            return json.load(handle)


    def token_sequence(token):
        if not token.startswith("v1:"):
            raise ValueError("unexpected sync token " + token)
        return int(token[3:])


    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            sys.stderr.write("stub-opc: " + (fmt % args) + "\n")

        def send_json(self, status, payload, session_id=None):
            body = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            if session_id:
                self.send_header("Mcp-Session-Id", session_id)
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            global next_session
            if self.path != "/mcp":
                self.send_error(404)
                return

            length = int(self.headers.get("Content-Length", "0"))
            try:
                request = json.loads(self.rfile.read(length))
            except json.JSONDecodeError:
                self.send_error(400)
                return

            if self.headers.get("Authorization", "") != "Bearer " + API_KEY:
                record({"method": request.get("method"), "auth": "rejected"})
                self.send_error(401)
                return

            method = request.get("method")
            if method == "initialize":
                next_session += 1
                session_id = "session-" + str(next_session)
                sessions.add(session_id)
                record({"method": "initialize"})
                self.send_json(
                    200,
                    {
                        "jsonrpc": "2.0",
                        "id": request.get("id"),
                        "result": {
                            "protocolVersion": "2025-06-18",
                            "capabilities": {},
                            "serverInfo": {"name": "stub-opc", "version": "1.0"},
                        },
                    },
                    session_id=session_id,
                )
                return

            if method == "notifications/initialized":
                record({"method": "notifications/initialized"})
                self.send_response(202)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return

            if method == "tools/call":
                if self.headers.get("Mcp-Session-Id", "") not in sessions:
                    self.send_error(404)
                    return
                self.handle_tool(request)
                return

            self.send_error(400)

        def handle_tool(self, request):
            params = request.get("params") or {}
            if params.get("name") != "list_events":
                self.send_json(
                    200,
                    {
                        "jsonrpc": "2.0",
                        "id": request.get("id"),
                        "error": {"code": -32601, "message": "unknown tool"},
                    },
                )
                return

            args = params.get("arguments") or {}
            sync_token = args.get("sync_token", "")
            record(
                {
                    "method": "list_events",
                    "sync_token": sync_token,
                    "event_types": args.get("event_types"),
                    "exclude_actors": args.get("exclude_actors"),
                    "limit": args.get("limit"),
                }
            )

            if sync_token and os.path.exists(EXPIRE_MARKER):
                os.remove(EXPIRE_MARKER)
                self.send_json(
                    200,
                    {
                        "jsonrpc": "2.0",
                        "id": request.get("id"),
                        "result": {
                            "content": [
                                {"type": "text", "text": "sync token expired"}
                            ],
                            "structuredContent": {
                                "success": False,
                                "errorCode": "410",
                                "errorMsg": "sync token expired",
                            },
                        },
                    },
                )
                return

            control = load_control()
            events = control.get("events", [])
            if sync_token:
                after = token_sequence(sync_token)
                events = [event for event in events if int(event["seq"]) > after]

            self.send_json(
                200,
                {
                    "jsonrpc": "2.0",
                    "id": request.get("id"),
                    "result": {
                        "content": [{"type": "text", "text": "event page"}],
                        "structuredContent": {
                            "success": True,
                            "events": events,
                            "nextSyncToken": control.get("nextSyncToken", ""),
                            "hasMore": control.get("hasMore", False),
                        },
                    },
                },
            )


    if INITIAL_EVENTS and not os.path.exists(CONTROL_FILE):
        shutil.copyfile(INITIAL_EVENTS, CONTROL_FILE)

    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
  '';

  # Signs and posts webhook bodies with the test secret, including the
  # negative variants that must be rejected.
  webhookClient = pkgs.writeText "supernote-webhook-client.py" ''
    import argparse
    import hashlib
    import hmac
    import json
    import urllib.error
    import urllib.request

    SECRET = b"${webhookSecret}"


    def main():
        parser = argparse.ArgumentParser()
        parser.add_argument("--url", default="http://127.0.0.1:18090/webhook")
        parser.add_argument("--event-type", default="note.processing_completed")
        parser.add_argument(
            "--mode",
            default="valid",
            choices=["valid", "wrong-secret", "tampered", "missing", "non-hex"],
        )
        args = parser.parse_args()

        body = json.dumps({"eventType": args.event_type}).encode()
        secret = b"wrong-secret" if args.mode == "wrong-secret" else SECRET
        signature = hmac.new(secret, body, hashlib.sha256).hexdigest()
        headers = {"Content-Type": "application/json"}
        if args.mode == "tampered":
            body += b" "
        if args.mode == "non-hex":
            headers["X-Supernote-Signature"] = "sha256=" + "z" * 64
        elif args.mode != "missing":
            headers["X-Supernote-Signature"] = "sha256=" + signature

        request = urllib.request.Request(
            args.url, data=body, headers=headers, method="POST"
        )
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                print(response.status)
        except urllib.error.HTTPError as error:
            print(error.code)


    main()
  '';
in
pkgs.testers.runNixOSTest {
  name = "supernote-bridge-webhook";

  nodes.machine =
    { ... }:
    {
      imports = [
        ./default.nix
        fakeSops
      ];

      networking.hostName = "machine";

      sops.secrets."supernote-opc/webhook-secret" = { };
      sops.secrets."supernote-bridge/opc-api-key" = { };

      my.supernoteBridge = {
        enable = true;
        port = 18090;
        firewallInterface = null;
        opcMcpUrl = "http://127.0.0.1:18081/mcp";
        excludePaths = [ "/NOTE/Note/Archive" ];
      };

      systemd = {
        tmpfiles.settings."10-test-secrets" = {
          "/run/secrets".d.mode = "0755";
          "/run/secrets/supernote-opc".d.mode = "0755";
          "/run/secrets/supernote-bridge".d.mode = "0755";
          "/run/secrets/supernote-opc/webhook-secret".f = {
            mode = "0400";
            argument = webhookSecret;
          };
          "/run/secrets/supernote-bridge/opc-api-key".f = {
            mode = "0400";
            argument = opcApiKey;
          };
        };

        services = {
          stub-opc = {
            wantedBy = [ "multi-user.target" ];
            before = [ "supernote-bridge.service" ];
            environment.STUB_INITIAL_EVENTS = "${initialEvents}";
            serviceConfig = {
              Type = "simple";
              StateDirectory = "stub-opc";
              ExecStart = "${pkgs.python3}/bin/python3 ${stubOpc}";
              # Type=simple reports started before Python binds the socket, so
              # hold the unit's start job until the MCP port answers. The bridge
              # orders itself after this unit, which keeps the first catch-up from
              # racing the stub.
              ExecStartPost = "${pkgs.coreutils}/bin/timeout 30 ${pkgs.bash}/bin/bash -c 'until ${pkgs.curl}/bin/curl -s -o /dev/null http://127.0.0.1:18081/mcp; do sleep 0.1; done'";
            };
          };

          supernote-bridge = {
            wants = [ "stub-opc.service" ];
            after = [ "stub-opc.service" ];
          };
        };
      };
    };

  testScript = ''
    import json
    import time

    def journal():
        return machine.succeed(
            "journalctl -u supernote-bridge.service --no-pager -o cat"
        )

    def stub_calls(method):
        output = machine.succeed(
            "cat /var/lib/stub-opc/requests.log 2>/dev/null || true"
        )
        calls = [json.loads(line) for line in output.splitlines() if line.strip()]
        return [call for call in calls if call.get("method") == method]

    def accepted_count():
        return journal().count("webhook accepted")

    def processed_seqs():
        seqs = []
        for line in journal().splitlines():
            if "processing notebook event" not in line:
                continue
            for field in line.split():
                if field.startswith("seq="):
                    seqs.append(field[len("seq="):])
        return seqs

    def set_events(events, next_token):
        payload = json.dumps(
            {
                "events": events,
                "nextSyncToken": next_token,
                "hasMore": False,
            }
        )
        machine.succeed(
            "cat > /var/lib/stub-opc/events.json.tmp <<'EOF'\n"
            + payload
            + "\nEOF\n"
            + "mv /var/lib/stub-opc/events.json.tmp /var/lib/stub-opc/events.json"
        )

    def note_event(seq, path="NOTE/Note/DAILY.note"):
        return {
            "seq": str(seq),
            "timestamp": 1754321400000 + seq,
            "eventType": "note.processing_completed",
            "actor": "system:processor",
            "entityType": "file",
            "entityId": str(seq),
            "relatedFileId": str(seq),
            "payload": {"file_id": str(seq), "file_path": path},
        }

    def webhook(event_type, mode="valid"):
        return machine.succeed(
            "${pkgs.python3}/bin/python3 ${webhookClient}"
            + " --event-type " + event_type
            + " --mode " + mode
        ).strip()

    def wait_for_processed(count):
        machine.wait_until_succeeds(
            "test \"$(journalctl -u supernote-bridge.service --no-pager -o cat"
            " | grep -c 'processing notebook event' || true)\" -eq " + str(count),
            timeout=30,
        )

    # 1. The module's unit starts and serves /healthz on the configured port.
    machine.start()
    machine.wait_for_unit("stub-opc.service")
    machine.wait_for_open_port(18081)
    machine.wait_for_unit("supernote-bridge.service")
    machine.wait_until_succeeds(
        "curl -fsS http://127.0.0.1:18090/healthz", timeout=30
    )
    machine.succeed("test \"$(curl -fsS http://127.0.0.1:18090/healthz)\" = ok")

    # 3. First start has no cursor, so it fast-forwards past the three
    # preloaded events and processes none of them.
    machine.wait_until_succeeds(
        "journalctl -u supernote-bridge.service --no-pager -o cat"
        " | grep -F 'fast-forwarded OPC event cursor to the end of the event log'",
        timeout=30,
    )
    machine.succeed(
        "journalctl -u supernote-bridge.service --no-pager -o cat"
        " | grep -F 'fast-forwarded OPC event cursor to the end of the event log'"
        " | grep -F 'sync_token=v1:3'"
    )
    assert processed_seqs() == [], processed_seqs()
    assert accepted_count() == 0
    calls = stub_calls("list_events")
    assert len(calls) == 1, calls
    assert calls[0]["sync_token"] == "", calls
    assert calls[0]["event_types"] == ["note.*"], calls
    assert calls[0]["exclude_actors"] == ["self"], calls
    assert calls[0]["limit"] == 200, calls

    # 2. Invalid signatures are rejected without an accepted-webhook log line
    # or a worker kick. The valid one below is a non-note event so it does not
    # kick the worker either.
    for mode in ["wrong-secret", "tampered", "missing", "non-hex"]:
        assert webhook("note.processing_completed", mode) == "401", mode
        assert accepted_count() == 0, mode
        assert len(stub_calls("list_events")) == 1, mode

    assert webhook("file.created") == "200"
    machine.wait_until_succeeds(
        "journalctl -u supernote-bridge.service --no-pager -o cat"
        " | grep -F 'event_type=file.created kicked=false'",
        timeout=30,
    )
    assert accepted_count() == 1

    # 5. A non-note event answers 200, logs kicked=false, and does not trigger
    # catch-up. Give a wrong implementation time to kick before checking.
    before = len(stub_calls("list_events"))
    assert webhook("file.deleted") == "200"
    machine.wait_until_succeeds(
        "journalctl -u supernote-bridge.service --no-pager -o cat"
        " | grep -F 'event_type=file.deleted kicked=false'",
        timeout=30,
    )
    time.sleep(1)
    assert len(stub_calls("list_events")) == before, stub_calls("list_events")

    # 4. Two new events plus a signed note webhook process exactly those two,
    # in order, from the stored cursor v1:3.
    set_events(
        [note_event(1), note_event(2), note_event(3), note_event(4), note_event(5)],
        "v1:5",
    )
    assert webhook("note.processing_completed") == "200"
    wait_for_processed(2)
    assert processed_seqs() == ["4", "5"], processed_seqs()
    calls = stub_calls("list_events")
    assert len(calls) == 2, calls
    assert calls[-1]["sync_token"] == "v1:3", calls

    # 6. Events added without a webhook are picked up by the startup catch-up
    # after a restart, exactly once; the cursor survives the restart.
    set_events(
        [
            note_event(1),
            note_event(2),
            note_event(3),
            note_event(4),
            note_event(5),
            note_event(6),
            note_event(7),
        ],
        "v1:7",
    )
    machine.succeed("systemctl restart supernote-bridge.service")
    machine.wait_for_unit("supernote-bridge.service")
    machine.wait_until_succeeds(
        "curl -fsS http://127.0.0.1:18090/healthz", timeout=30
    )
    wait_for_processed(4)
    assert processed_seqs() == ["4", "5", "6", "7"], processed_seqs()
    calls = stub_calls("list_events")
    assert calls[-1]["sync_token"] == "v1:5", calls
    machine.succeed(
        "test \"$(${pkgs.sqlite}/bin/sqlite3"
        " /var/lib/supernote-bridge/state.db"
        " \"select value from meta where key = 'opc_sync_token'\")\" = v1:7"
    )

    # 7. An expired cursor logs a warning, fast-forwards past the two new
    # events without processing them, and keeps working for later events.
    set_events(
        [
            note_event(1),
            note_event(2),
            note_event(3),
            note_event(4),
            note_event(5),
            note_event(6),
            note_event(7),
            note_event(8),
            note_event(9),
        ],
        "v1:9",
    )
    machine.succeed("touch /var/lib/stub-opc/expire-next")
    assert webhook("note.processing_completed") == "200"
    machine.wait_until_succeeds(
        "journalctl -u supernote-bridge.service --no-pager -o cat"
        " | grep -F 'OPC event cursor expired; fast-forwarding'",
        timeout=30,
    )
    machine.wait_until_succeeds(
        "test \"$(journalctl -u supernote-bridge.service --no-pager -o cat"
        " | grep -c 'fast-forwarded OPC event cursor' || true)\" -eq 2",
        timeout=30,
    )
    assert processed_seqs() == ["4", "5", "6", "7"], processed_seqs()

    set_events(
        [
            note_event(1),
            note_event(2),
            note_event(3),
            note_event(4),
            note_event(5),
            note_event(6),
            note_event(7),
            note_event(8),
            note_event(9),
            note_event(10),
            note_event(11),
        ],
        "v1:11",
    )
    assert webhook("note.processing_completed") == "200"
    wait_for_processed(6)
    assert processed_seqs() == ["4", "5", "6", "7", "10", "11"], processed_seqs()
    calls = stub_calls("list_events")
    assert calls[-1]["sync_token"] == "v1:9", calls
    machine.succeed(
        "test \"$(${pkgs.sqlite}/bin/sqlite3"
        " /var/lib/supernote-bridge/state.db"
        " \"select value from meta where key = 'opc_sync_token'\")\" = v1:11"
    )

    # 9. Folder filters: a nested notebook under /NOTE is processed, while the
    # old outbox copy, an excluded folder, a non-notebook, and a file outside
    # /NOTE are skipped. Paths use the form OPC puts in event payloads, without
    # a leading slash.
    set_events(
        [
            note_event(1),
            note_event(2),
            note_event(3),
            note_event(4),
            note_event(5),
            note_event(6),
            note_event(7),
            note_event(8),
            note_event(9),
            note_event(10),
            note_event(11),
            note_event(12, "NOTE/Note/Projects/WORK.note"),
            note_event(13, "NOTE/Note/Supernote Bridge.note"),
            note_event(14, "NOTE/Note/Archive/OLD.note"),
            note_event(15, "NOTE/Note/DAILY.pdf"),
            note_event(16, "OTHER/Note/OUTSIDE.note"),
        ],
        "v1:16",
    )
    assert webhook("note.processing_completed") == "200"
    wait_for_processed(7)
    assert processed_seqs() == ["4", "5", "6", "7", "10", "11", "12"], processed_seqs()
    machine.succeed(
        "journalctl -u supernote-bridge.service --no-pager -o cat"
        " | grep -F 'processing notebook event'"
        " | grep -F 'file_path=NOTE/Note/Projects/WORK.note'"
    )
    assert processed_seqs().count("13") == 0, processed_seqs()
    assert processed_seqs().count("14") == 0, processed_seqs()
    assert processed_seqs().count("15") == 0, processed_seqs()
    assert processed_seqs().count("16") == 0, processed_seqs()

    # 8. The unit really is hardened, and the dynamic user can still write the
    # SQLite cursor in its state directory.
    hardening = machine.succeed(
        "systemctl show supernote-bridge.service"
        " -p DynamicUser -p ProtectSystem -p NoNewPrivileges"
    )
    assert "DynamicUser=yes" in hardening, hardening
    assert "ProtectSystem=strict" in hardening, hardening
    assert "NoNewPrivileges=yes" in hardening, hardening
    machine.succeed("test -s /var/lib/supernote-bridge/state.db")
    machine.succeed(
        "test \"$(stat -c %a /var/lib/supernote-bridge/state.db)\" = 600"
    )
    # DynamicUser makes /var/lib/supernote-bridge a symlink into
    # /var/lib/private; dereference it to check StateDirectoryMode.
    state_dir_mode = machine.succeed(
        "stat -Lc %a /var/lib/supernote-bridge"
    ).strip()
    assert state_dir_mode == "700", state_dir_mode
    machine.succeed("systemctl is-active --quiet supernote-bridge.service")
  '';
}
