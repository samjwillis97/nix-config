{
  pkgs,
  ...
}:

# End-to-end check for supernote-bridge against the real stack.
#
# One VM runs a real Open Private Cloud container (the patched image from
# packages/supernote-opc-image, which pins upstream v0.30.0) with its real
# OCR/summary/embedding pipeline, the packaged bridge through the
# real my.supernoteBridge module, and a real Radicale CalDAV server. The only
# stubs are the OpenAI-compatible endpoints (OCR/summary/embedding and the
# bridge's own extraction model) and the fake SOPS module that supplies plain
# credential files, exactly as tests.nix does.
#
# The notebook is authored with the image's own supernote.notebook.author code
# in the "handwriting" style so MAINLAYER has ink and OPC's blank-page guard
# sends it through OCR. upload_document format="note" is not usable here: it
# renders onto BGLAYER, which OPC treats as a blank page and never OCRs.

let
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

  # The patched image teeny deploys: pinned upstream v0.30.0 plus the layer
  # that serializes the login challenge timestamp as an int64.
  opcImage = pkgs.callPackage ../../packages/supernote-opc-image { };
  opcImageRef = opcImage.passthru.ref;

  dataDir = "/var/lib/supernote-opc";
  adminEmail = "admin@example.invalid";
  adminPassword = "bridge-test-password";
  webhookSecret = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  caldavUser = "bridge";
  caldavPassword = "caldav-test-password";

  opcConfig = pkgs.writeText "supernote-opc-e2e-config.yaml" ''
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
    ai:
      providers:
        stub:
          type: openai
          base_url: "http://10.88.0.1:18080/v1"
          api_key: "stub-key"
      ocr:
        provider: stub
        model: stub-ocr
      summary:
        provider: stub
        model: stub-summary
      embedding:
        provider: stub
        model: stub-embed
  '';
in
pkgs.testers.runNixOSTest {
  name = "supernote-bridge-e2e";

  nodes.machine =
    { lib, ... }:
    {
      imports = [
        ./default.nix
        ../ingress.nix
        fakeSops
      ];

      networking.hostName = "supernote-bridge-e2e";
      time.timeZone = "UTC";

      virtualisation = {
        memorySize = 4096;
        diskSize = 12288;
        cores = 2;
        podman = {
          enable = true;
          dockerCompat = true;
          defaultNetwork.settings.dns_enabled = true;
        };
        oci-containers.backend = "podman";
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

      services.radicale = {
        enable = true;
        settings = {
          server.hosts = [ "127.0.0.1:5232" ];
          auth = {
            type = "htpasswd";
            htpasswd_filename = "/etc/radicale/users";
            htpasswd_encryption = "plain";
          };
          rights.type = "owner_only";
        };
      };

      environment = {
        etc = {
          "radicale/users".text = "${caldavUser}:${caldavPassword}\n";
          "e2e/stub-openai.py".source = ./e2e/stub-openai.py;
          "e2e/opc-api.py".source = ./e2e/opc-api.py;
          "e2e/caldav-api.py".source = ./e2e/caldav-api.py;
          "e2e/make-note.py".source = ./e2e/make-note.py;
          "e2e/journal.py".source = ./e2e/journal.py;
          "e2e/sydney.py".source = ./e2e/sydney.py;
          "e2e/webhook.py".source = ./e2e/webhook.py;
        };
        systemPackages = with pkgs; [
          curl
          jq
          python3
          sqlite
        ];
      };

      sops.secrets = {
        "supernote-opc/webhook-secret" = { };
        "supernote-bridge/opc-api-key" = { };
        "supernote-bridge/llm-api-key" = { };
        "supernote-bridge/caldav-password" = { };
        "supernote-bridge/api-device-token" = { };
        "supernote-bridge/api-agent-token" = { };
      };

      my.supernoteBridge = {
        enable = true;
        port = 18090;
        firewallInterface = "podman0";
        opcMcpUrl = "http://127.0.0.1:18081/mcp";
        caldav.url = "http://127.0.0.1:5232";
        caldav.user = caldavUser;
        calendarName = "Supernote";
        taskListName = "Supernote Tasks";
        timezone = "Australia/Sydney";
        minConfidence = 0.7;
        taskSyncInterval = "3s";
        llm = {
          baseUrl = "http://127.0.0.1:18080/v1";
          model = "stub-model";
          structuredOutput = "json_object";
        };
      };

      networking.firewall.interfaces.podman0.allowedTCPPorts = [ 18080 ];

      systemd = {
        tmpfiles = {
          rules = [
            "d ${dataDir} 0750 1000 1000 -"
            "d ${dataDir}/config 0755 1000 1000 -"
            "d ${dataDir}/e2e 0755 1000 1000 -"
            "d /var/lib/stub-llm 0755 root root -"
          ];

          settings."10-e2e-secrets" = {
            "/run/secrets".d.mode = "0755";
            "/run/secrets/supernote-opc".d.mode = "0755";
            "/run/secrets/supernote-bridge".d.mode = "0755";
            "/run/secrets/supernote-opc/webhook-secret".f = {
              mode = "0400";
              argument = webhookSecret;
            };
            "/run/secrets/supernote-bridge/opc-api-key".f = {
              mode = "0400";
              argument = "placeholder-replaced-by-the-test";
            };
            "/run/secrets/supernote-bridge/llm-api-key".f = {
              mode = "0400";
              argument = "stub-key";
            };
            "/run/secrets/supernote-bridge/caldav-password".f = {
              mode = "0400";
              argument = caldavPassword;
            };
            "/run/secrets/supernote-bridge/api-device-token".f = {
              mode = "0400";
              argument = "e2e-device-token";
            };
            "/run/secrets/supernote-bridge/api-agent-token".f = {
              mode = "0400";
              argument = "e2e-agent-token";
            };
          };
        };

        services = {
          stub-llm = {
            wantedBy = [ "multi-user.target" ];
            before = [ "supernote-opc.service" ];
            serviceConfig = {
              ExecStart = "${pkgs.python3}/bin/python3 /etc/e2e/stub-openai.py";
              Restart = "always";
              StateDirectory = "stub-llm";
              StateDirectoryMode = "0755";
            };
          };

          supernote-opc = {
            preStart = ''
              ${pkgs.coreutils}/bin/install -Dm 0640 -o 1000 -g 1000 ${opcConfig} ${dataDir}/config/config.yaml
            '';
            preStop = pkgs.lib.mkForce ''
              podman stop --ignore --time 90 --cidfile=/run/supernote-opc/ctr-id
            '';
            serviceConfig.TimeoutStopSec = pkgs.lib.mkForce "2min";
          };

          # The first bridge start must happen after the initial notebook has
          # already been processed, so the fast-forward branch is observable.
          supernote-bridge.wantedBy = lib.mkForce [ ];
        };
      };
    };

  testScript = ''
    import base64
    import json
    import re
    import shlex

    OPC = (
        "OPC_BASE=http://127.0.0.1:19081 "
        "OPC_MCP_URL=http://127.0.0.1:18081/mcp "
        "OPC_EMAIL=${adminEmail} "
        "OPC_PASSWORD=${adminPassword} "
        "OPC_API_KEY_FILE=/run/secrets/supernote-bridge/opc-api-key "
    )
    CALDAV = (
        "CALDAV_BASE=http://127.0.0.1:5232/ "
        "CALDAV_USER=bridge "
        "CALDAV_PASSWORD=caldav-test-password "
    )
    BRIDGE_JOURNAL = "journalctl -u supernote-bridge.service --no-pager -o cat"

    def write_file(path, text):
        encoded = base64.b64encode(text.encode()).decode()
        machine.succeed("printf %s " + encoded + " | base64 -d > " + shlex.quote(path))

    def opc(*args):
        return machine.succeed(
            OPC + "python3 /etc/e2e/opc-api.py "
            + " ".join(shlex.quote(str(arg)) for arg in args),
            timeout=120,
        )

    def opc_json(*args):
        return json.loads(opc(*args))

    def caldav(*args):
        return json.loads(
            machine.succeed(
                CALDAV + "python3 /etc/e2e/caldav-api.py "
                + " ".join(shlex.quote(str(arg)) for arg in args),
                timeout=120,
            )
        )

    def bridge_journal():
        return machine.succeed(BRIDGE_JOURNAL)

    def journal_count(text):
        return sum(1 for line in bridge_journal().splitlines() if text in line)

    def completion_count():
        return sum(
            1
            for line in bridge_journal().splitlines()
            if 'msg="processing notebook event"' in line
            and "event_type=note.processing_completed" in line
        )

    def wait_completion(count, timeout=120):
        wait_journal(
            'msg="processing notebook event" event_type=note.processing_completed',
            count,
            timeout=timeout,
        )

    def wait_journal(text, count=1, timeout=60):
        machine.wait_until_succeeds(
            "test \"$(" + BRIDGE_JOURNAL + " | grep -F -c " + shlex.quote(text)
            + " || true)\" -ge " + str(count),
            timeout=timeout,
        )

    def wait_settled(completions):
        machine.wait_until_succeeds(
            BRIDGE_JOURNAL + " > /tmp/bridge-journal.txt; "
            + "python3 /etc/e2e/journal.py settled /tmp/bridge-journal.txt "
            + str(completions),
            timeout=45,
        )

    def stub_count(kind):
        output = machine.succeed(
            "grep -F -c " + shlex.quote('"kind": "' + kind + '"')
            + " /var/lib/stub-llm/requests.log || true"
        ).strip()
        return int(output or "0")

    def stub_tail():
        return machine.succeed("tail -n 10 /var/lib/stub-llm/requests.log 2>/dev/null || true")

    def last_stub(kind):
        output = machine.succeed(
            "grep -F " + shlex.quote('"kind": "' + kind + '"')
            + " /var/lib/stub-llm/requests.log | tail -n 1 || true"
        ).strip()
        return json.loads(output) if output else {}

    def set_control(ocr=None, default=None, items=None):
        control = {
            "bridge_items": [] if items is None else items,
            "summary_segments": [
                {
                    "date_range": "2026-09-28",
                    "summary": "- Stub summary for the page.",
                    "extracted_dates": ["2026-09-28"],
                    "page_refs": [1],
                }
            ],
            "embedding": [0.11, 0.22, 0.33, 0.44, 0.55, 0.66, 0.77, 0.88],
        }
        if ocr is not None:
            control["ocr"] = ocr
        control["ocr_default"] = (
            default if default is not None else "stub title transcript"
        )
        write_file("/var/lib/stub-llm/control.json", json.dumps(control))

    def cursor():
        return machine.succeed(
            "sqlite3 /var/lib/supernote-bridge/state.db "
            + shlex.quote("select value from meta where key = 'opc_sync_token'")
        ).strip()

    def state_rows(sql):
        return machine.succeed(
            "sqlite3 /var/lib/supernote-bridge/state.db " + shlex.quote(sql)
        ).strip()

    def write_note(pages):
        spec = {
            "created_at": "2026-09-28T00:00:00+00:00",
            "seed": 0,
            "pages": pages,
        }
        write_file("/tmp/note-spec.json", json.dumps(spec))
        machine.succeed("podman cp /tmp/note-spec.json supernote-opc:/tmp/note-spec.json")
        return json.loads(
            machine.succeed(
                "podman exec supernote-opc python3 /tmp/make-note.py "
                "/data/e2e/DAILY.note /tmp/note-spec.json"
            )
        )

    def upload_note(overwrite):
        return opc_json(
            "upload-note",
            "/var/lib/supernote-opc/e2e/DAILY.note",
            "/NOTE",
            "DAILY.note",
            "true" if overwrite else "false",
        )

    def transcript(file_id):
        return json.loads(opc("transcript", file_id))

    def wait_transcript(file_id, needle, timeout=180):
        machine.wait_until_succeeds(
            OPC + "python3 /etc/e2e/opc-api.py transcript " + str(file_id)
            + " | grep -F -q " + shlex.quote(needle),
            timeout=timeout,
        )

    def wait_opc_completion(file_id, timeout=180):
        expression = (
            'any(.events[]; .eventType == "note.processing_completed" '
            "and .relatedFileId == " + json.dumps(str(file_id)) + ")"
        )
        machine.wait_until_succeeds(
            OPC + "python3 /etc/e2e/opc-api.py events | jq -e "
            + shlex.quote(expression),
            timeout=timeout,
        )

    def opc_giveup_count(event_type):
        output = machine.succeed(
            "podman logs supernote-opc 2>&1 | grep -F " + shlex.quote(event_type)
            + " | grep -F -c 'failed after 3 attempts; giving up' || true"
        ).strip()
        return int(output or "0")

    def wait_opc_webhook_giveup(event_type, minimum=1, timeout=90):
        machine.wait_until_succeeds(
            "test \"$(podman logs supernote-opc 2>&1 | grep -F "
            + shlex.quote(event_type)
            + " | grep -F -c 'failed after 3 attempts; giving up' || true)\" -ge "
            + str(minimum),
            timeout=timeout,
        )

    def page_id_of(text):
        match = re.search(r"Page ID: (\S+)", text)
        if not match:
            raise AssertionError("transcript has no Page ID: " + text)
        return match.group(1)

    def tasks():
        return opc_json("list-tasks")

    def wait_task(title, count=1, timeout=120):
        expression = "map(select(.title == $t)) | length >= " + str(count)
        machine.wait_until_succeeds(
            OPC + "python3 /etc/e2e/opc-api.py list-tasks | jq -e --arg t "
            + shlex.quote(title) + " " + shlex.quote(expression),
            timeout=timeout,
        )

    def wait_task_status(title, status, timeout=120):
        expression = (
            "map(select(.title == $t and .status == $s)) | length == 1"
        )
        machine.wait_until_succeeds(
            OPC + "python3 /etc/e2e/opc-api.py list-tasks | jq -e --arg t "
            + shlex.quote(title) + " --arg s " + shlex.quote(status) + " "
            + shlex.quote(expression),
            timeout=timeout,
        )

    def wait_collection_objects(kind, href, count, timeout=120):
        machine.wait_until_succeeds(
            CALDAV + "python3 /etc/e2e/caldav-api.py " + kind + " "
            + shlex.quote(href) + " | jq -e " + shlex.quote("length == " + str(count)),
            timeout=timeout,
        )

    def ics_value(data, prop):
        for line in data.splitlines():
            if line.startswith(prop + ":") or line.startswith(prop + ";"):
                return line.split(":", 1)[1]
        return ""

    def zulu(local):
        return machine.succeed(
            "python3 /etc/e2e/sydney.py " + shlex.quote(local)
        ).strip()

    def assert_task_count(count):
        actual = tasks()
        assert len(actual) == count, actual
        return actual

    machine.start()
    machine.wait_for_unit("stub-llm.service")
    machine.wait_for_unit("radicale.service")
    machine.wait_for_open_port(5232)
    machine.wait_for_unit("supernote-opc.service", timeout=120)
    machine.wait_until_succeeds(
        "curl -fsS http://127.0.0.1:19081/api/health", timeout=180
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

    # --- Bootstrap OPC -----------------------------------------------------
    # Registration has to happen before OPC starts resolving webhook endpoint
    # users. The endpoint is skipped at the first startup; restarting after
    # registration activates it, as tests-opc.nix pins down.
    machine.succeed(OPC + "python3 /etc/e2e/opc-api.py register")
    machine.succeed(OPC + "python3 /etc/e2e/opc-api.py create-key")
    machine.succeed("systemctl restart supernote-opc.service")
    machine.wait_until_succeeds(
        "curl -fsS http://127.0.0.1:19081/api/health", timeout=180
    )
    machine.wait_until_succeeds(
        "podman logs supernote-opc 2>&1 | grep -F "
        + shlex.quote("WebhookService started with 1 endpoint(s)."),
        timeout=60,
    )
    machine.succeed("podman cp /etc/e2e/make-note.py supernote-opc:/tmp/make-note.py")

    # --- Initial notebook, processed before the bridge's first start --------
    initial_text = "Groceries but no actions yet"
    set_control(default=initial_text, items=[])
    write_note([
        {
            "date": "2026-09-28T00:00:00+00:00",
            "markdown": "Groceries\n\nnot written yet",
        }
    ])
    uploaded = upload_note(False)
    file_id = uploaded["file"]["file_id"]
    wait_transcript(file_id, "Page Date (Inferred): 2026-09-28")
    wait_transcript(file_id, initial_text)
    initial_transcript = transcript(file_id)
    page_id = page_id_of(initial_transcript)
    wait_opc_completion(file_id)
    wait_opc_webhook_giveup("note.processing_completed")

    # The baseline one-shot unit enumerates every notebook under /NOTE through
    # real OPC and marks all of the only notebook's existing pages as handled.
    # It must leave the bridge stopped and the event cursor untouched.
    machine.succeed("systemctl start supernote-bridge-baseline.service")
    machine.succeed(
        "journalctl -u supernote-bridge-baseline.service --no-pager -o cat"
        " | grep -F 'DAILY.note: marked 1 page(s) as handled, left 0 for the next run, skipped 0'"
    )
    machine.fail("systemctl is-active --quiet supernote-bridge.service")
    machine.fail("systemctl is-active --quiet supernote-bridge-baseline.service")
    assert cursor() == "", cursor()
    print("SCENARIO 8z PASS: baseline unit enumerated /NOTE and marked every existing page")

    # The bridge has no cursor yet. It must fast-forward past the event
    # produced above without processing the notebook.
    machine.succeed("systemctl start supernote-bridge.service")
    machine.wait_for_unit("supernote-bridge.service")
    machine.wait_until_succeeds(
        "curl -fsS http://127.0.0.1:18090/healthz", timeout=30
    )
    machine.wait_until_succeeds(
        BRIDGE_JOURNAL + " | grep -F 'fast-forwarded OPC event cursor to the end of the event log'",
        timeout=60,
    )
    wait_journal("Fastmail collections ready")
    assert completion_count() == 0, bridge_journal()
    assert tasks() == [], tasks()
    stored_cursor = cursor()
    assert stored_cursor, "fast-forward did not store a cursor"
    collections = caldav("collections")
    calendar = next(item for item in collections if item["name"] == "Supernote")
    task_list = next(item for item in collections if item["name"] == "Supernote Tasks")
    assert set(calendar["components"]) == {"VEVENT"}, calendar
    assert set(task_list["components"]) == {"VTODO"}, task_list
    calendar_href = calendar["href"]
    task_list_href = task_list["href"]
    assert caldav("events", calendar_href) == []
    assert caldav("todos", task_list_href) == []
    print("SCENARIO 8a PASS: first start fast-forwarded, no items, cursor", stored_cursor)

    # --- Scenario 1: happy path --------------------------------------------
    happy_text = "Groceries\nbuy milk\nCall vet Thursday 2pm"
    happy_items = [
        {
            "kind": "task",
            "text": "Buy milk",
            "detail": None,
            "quote": "buy milk",
            "confidence": 0.95,
            "matches": None,
            "due": None,
            "start": None,
            "end": None,
            "all_day": None,
            "location": None,
        },
        {
            "kind": "event",
            "text": "Call vet",
            "detail": None,
            "quote": "Call vet Thursday 2pm",
            "confidence": 0.9,
            "matches": None,
            "due": None,
            "start": "2026-10-01T14:00",
            "end": "2026-10-01T15:00",
            "all_day": False,
            "location": None,
        },
    ]
    set_control(ocr={page_id: happy_text}, items=happy_items)
    bridge_before = stub_count("bridge")
    opc("reprocess", file_id, "ocr")
    wait_completion(1)
    wait_settled(1)
    wait_task("Buy milk")
    wait_collection_objects("todos", task_list_href, 1)
    wait_collection_objects("events", calendar_href, 1)
    wait_task_status("Buy milk", "needsAction")
    assert journal_count('msg="webhook accepted" event_type=note.processing_completed') >= 1, bridge_journal()
    assert stub_count("bridge") == bridge_before + 1, stub_tail()
    assert completion_count() == 1, bridge_journal()
    happy_tasks = assert_task_count(1)
    assert happy_tasks[0]["title"] == "Buy milk", happy_tasks
    link = happy_tasks[0]["link"]
    assert link is not None, happy_tasks
    assert str(link["fileId"]) == str(file_id), link
    assert link["filePath"] == "/NOTE/DAILY.note", link
    assert link["pageId"] == page_id, link
    assert link["page"] == 1, link
    opc_task_id = happy_tasks[0]["task_id"]
    events = caldav("events", calendar_href)
    assert len(events) == 1, events
    happy_event = events[0]
    assert ics_value(happy_event["data"], "SUMMARY") == "Call vet", happy_event
    expected_start = zulu("2026-10-01T14:00")
    expected_end = zulu("2026-10-01T15:00")
    assert ics_value(happy_event["data"], "DTSTART") == expected_start, happy_event
    assert ics_value(happy_event["data"], "DTEND") == expected_end, happy_event
    assert expected_start == "20261001T040000Z", expected_start
    todos = caldav("todos", task_list_href)
    assert len(todos) == 1, todos
    assert ics_value(todos[0]["data"], "UID") == "supernote-task-" + opc_task_id + "@supernote", todos[0]
    assert ics_value(todos[0]["data"], "SUMMARY") == "Buy milk", todos[0]
    # The reminder names the notebook and page, not the opaque file ID, and
    # does not repeat the handwriting.
    todo_notes = ics_value(todos[0]["data"], "DESCRIPTION").replace("\\,", ",")
    assert todo_notes.startswith("From Supernote: DAILY, page "), todo_notes
    assert "buy milk" not in todo_notes.lower(), todo_notes
    assert str(file_id) not in todo_notes, todo_notes
    # Every written item is logged with its outcome, and the info log never
    # contains page text.
    assert journal_count("outcome=synced") >= 2, bridge_journal()
    assert journal_count('msg="page extracted"') >= 1, bridge_journal()
    assert "buy milk" not in bridge_journal().lower(), bridge_journal()
    print(
        "SCENARIO 1 PASS: task", opc_task_id, "event start", expected_start,
        "event end", expected_end, "vTODO", ics_value(todos[0]["data"], "UID"),
    )

    # --- Scenario 2: idempotence on an unchanged page ----------------------
    bridge_before = stub_count("bridge")
    completion_before = completion_count()
    opc("reprocess", file_id, "ocr")
    wait_completion(completion_before + 1)
    wait_settled(completion_before + 1)
    assert stub_count("bridge") == bridge_before, stub_tail()
    assert len(tasks()) == 1, tasks()
    assert len(caldav("events", calendar_href)) == 1
    assert len(caldav("todos", task_list_href)) == 1
    print("SCENARIO 2 PASS: no second bridge model request, counts unchanged")

    # --- Scenario 3: reword with matches -----------------------------------
    item_id = state_rows(
        "select id from items where kind = 'task' and status = 'written' order by created_at limit 1"
    )
    assert item_id, "no written task item in state"
    reword_text = "Groceries\nbuy oat milk\nCall vet Thursday 2pm"
    reword_items = [
        {
            "kind": "task",
            "text": "Buy oat milk",
            "detail": None,
            "quote": "buy oat milk",
            "confidence": 0.97,
            "matches": item_id,
            "due": None,
            "start": None,
            "end": None,
            "all_day": None,
            "location": None,
        }
    ]
    set_control(ocr={page_id: reword_text}, items=reword_items)
    bridge_before = stub_count("bridge")
    completion_before = completion_count()
    opc("reprocess", file_id, "ocr")
    wait_completion(completion_before + 1)
    wait_settled(completion_before + 1)
    wait_task("Buy oat milk")
    assert stub_count("bridge") == bridge_before + 1, stub_tail()
    reworded = assert_task_count(1)
    assert reworded[0]["task_id"] == opc_task_id, reworded
    assert len(caldav("events", calendar_href)) == 1
    machine.wait_until_succeeds(
        CALDAV + "python3 /etc/e2e/caldav-api.py todos " + shlex.quote(task_list_href)
        + " | jq -e --arg s " + shlex.quote("Buy oat milk")
        + " " + shlex.quote("map(select(.data | contains($s))) | length == 1"),
        timeout=120,
    )
    assert len(caldav("todos", task_list_href)) == 1
    print("SCENARIO 3 PASS: reworded using item", item_id, "no duplicates")

    # --- Scenario 4: VTODO completion round trip and restart ----------------
    wait_collection_objects("todos", task_list_href, 1)
    todos = caldav("todos", task_list_href)
    todo_uid = ics_value(todos[0]["data"], "UID")
    completed = caldav("complete", task_list_href, todo_uid)
    print("COMPLETED VTODO", completed)
    wait_task_status("Buy oat milk", "completed", timeout=60)
    machine.wait_until_succeeds(
        BRIDGE_JOURNAL + " | grep -F 'task sync completed' | grep -F 'completed_local=1'",
        timeout=60,
    )
    machine.wait_until_succeeds(
        CALDAV + "python3 /etc/e2e/caldav-api.py todos " + shlex.quote(task_list_href)
        + " | jq -e " + shlex.quote(
            'map(select(.data | contains("STATUS:COMPLETED"))) | length == 1'
        ),
        timeout=60,
    )
    bridge_before = stub_count("bridge")
    machine.succeed("systemctl restart supernote-bridge.service")
    machine.wait_for_unit("supernote-bridge.service")
    machine.wait_until_succeeds("curl -fsS http://127.0.0.1:18090/healthz", timeout=30)
    wait_journal("task sync completed", 1, timeout=30)
    assert stub_count("bridge") == bridge_before, stub_tail()
    assert len(tasks()) == 1, tasks()
    assert tasks()[0]["status"] == "completed", tasks()
    assert len(caldav("events", calendar_href)) == 1
    todos = caldav("todos", task_list_href)
    assert len(todos) == 1, todos
    assert ics_value(todos[0]["data"], "STATUS") == "COMPLETED", todos
    machine.succeed("systemctl restart supernote-bridge.service")
    machine.wait_for_unit("supernote-bridge.service")
    machine.wait_until_succeeds("curl -fsS http://127.0.0.1:18090/healthz", timeout=30)
    assert len(tasks()) == 1
    assert tasks()[0]["status"] == "completed"
    assert len(caldav("todos", task_list_href)) == 1
    print("SCENARIO 4 PASS: completion propagated, restarts did not reopen or recreate")

    # --- Scenario 1b: second event across the Sydney DST change -------------
    # Page 2 is added by replacing the notebook with an otherwise identical
    # two-page version; page 1's PAGEID and rendered content remain the same,
    # so the bridge must skip it by hash and process only the new page.
    dst_text = "Dentist Monday 9am"
    dst_items = [
        {
            "kind": "event",
            "text": "Dentist",
            "detail": None,
            "quote": "Dentist Monday 9am",
            "confidence": 0.92,
            "matches": None,
            "due": None,
            "start": "2026-10-05T09:00",
            "end": "2026-10-05T10:00",
            "all_day": False,
            "location": None,
        }
    ]
    grown = write_note([
        {
            "date": "2026-09-28T00:00:00+00:00",
            "markdown": "Groceries\n\nnot written yet",
        },
        {
            "date": "2026-10-01T00:00:00+00:00",
            "markdown": "Dentist Monday 9am",
        },
    ])
    assert grown["page_ids"][0] == page_id, grown
    dst_page_id = grown["page_ids"][1]
    set_control(ocr={page_id: reword_text, dst_page_id: dst_text}, items=dst_items)
    bridge_before = stub_count("bridge")
    completion_before = completion_count()
    regrown = upload_note(True)
    assert str(regrown["file"]["file_id"]) == str(file_id), regrown
    wait_transcript(file_id, "Page Date (Inferred): 2026-10-01")
    wait_transcript(file_id, dst_text)
    wait_completion(completion_before + 1)
    wait_settled(completion_before + 1)
    assert stub_count("bridge") == bridge_before + 1, stub_tail()
    dst_request = last_stub("bridge")
    assert "Dentist Monday 9am" in dst_request.get("user_prompt", ""), dst_request
    assert "buy oat milk" not in dst_request.get("user_prompt", ""), dst_request
    wait_collection_objects("events", calendar_href, 2)
    grown_transcript = transcript(file_id)
    assert "Page ID: " + page_id in grown_transcript, grown_transcript
    dst_event = next(
        event
        for event in caldav("events", calendar_href)
        if ics_value(event["data"], "SUMMARY") == "Dentist"
    )
    expected_dst = zulu("2026-10-05T09:00")
    assert expected_dst == "20261004T220000Z", expected_dst
    assert ics_value(dst_event["data"], "DTSTART") == expected_dst, dst_event
    assert ics_value(dst_event["data"], "DTEND") == zulu("2026-10-05T10:00"), dst_event
    assert len(tasks()) == 1, tasks()
    assert len(caldav("todos", task_list_href)) == 1
    assert tasks()[0]["task_id"] == opc_task_id, tasks()
    print("SCENARIO 1b PASS: DST event starts", expected_dst, "no duplicate task")

    # --- Scenario 5: low confidence goes to proposals.jsonl -----------------
    low_text = "Maybe call the plumber Friday"
    low_items = [
        {
            "kind": "task",
            "text": "Call plumber",
            "detail": None,
            "quote": "Maybe call the plumber Friday",
            "confidence": 0.3,
            "matches": None,
            "due": None,
            "start": None,
            "end": None,
            "all_day": None,
            "location": None,
        }
    ]
    set_control(ocr={page_id: low_text, dst_page_id: dst_text}, items=low_items)
    bridge_before = stub_count("bridge")
    completion_before = completion_count()
    opc("reprocess", file_id, "ocr")
    wait_completion(completion_before + 1)
    wait_settled(completion_before + 1)
    assert stub_count("bridge") == bridge_before + 1, stub_tail()
    proposed_rows = state_rows("select status || '|' || text from items where status = 'proposed'")
    assert "proposed|Call plumber" in proposed_rows.splitlines(), proposed_rows
    proposal_actions = state_rows("select kind from actions where kind = 'proposal_shown'")
    assert "proposal_shown" in proposal_actions.splitlines(), proposal_actions
    outbox_actions = state_rows("select kind from actions where kind like 'outbox_%'")
    assert outbox_actions == "", outbox_actions
    assert len(tasks()) == 1, tasks()
    assert all(task["title"] != "Call plumber" for task in tasks()), tasks()
    assert len(caldav("todos", task_list_href)) == 1
    assert len(caldav("events", calendar_href)) == 2
    assert all(
        ics_value(event["data"], "SUMMARY") != "Call plumber"
        for event in caldav("events", calendar_href)
    )
    proposals_path = "/var/lib/supernote-bridge/proposals.jsonl"
    machine.wait_until_succeeds("test -s " + proposals_path, timeout=30)
    proposal_records = [
        json.loads(line)
        for line in machine.succeed("cat " + proposals_path).splitlines()
        if line.strip()
    ]
    assert len(proposal_records) == 1, proposal_records
    proposal = proposal_records[0]
    assert proposal["notebook_path"] == "/NOTE/DAILY.note", proposal
    assert proposal["page"] == 1, proposal
    assert proposal["page_id"] == page_id, proposal
    assert proposal["kind"] == "task", proposal
    assert proposal["text"] == "Call plumber", proposal
    assert proposal["quote"] == low_text, proposal
    assert proposal["due"] is None and proposal["start"] is None, proposal
    assert proposal["end"] is None and proposal["all_day"] is False, proposal
    assert proposal["group"] == "", proposal
    assert proposal["confidence"] == 0.3, proposal
    assert (
        proposal["held_back"]
        == "confidence 0.30 is below the 0.70 threshold"
    ), proposal
    assert proposal["model_reason"] == "", proposal
    assert "timestamp" in proposal, proposal
    assert all(
        item["name"] != "Supernote Bridge.note"
        for item in opc_json("list-files", "/NOTE")
    ), opc_json("list-files", "/NOTE")
    assert journal_count("outcome=proposed") == 1, bridge_journal()
    assert journal_count("confidence 0.30 is below the 0.70 threshold") == 1, bridge_journal()
    print(
        "SCENARIO 5 PASS: proposals.jsonl has the full proposal, state proposed row recorded, "
        "no OPC task/event and no outbox notebook",
    )

    # --- Scenario 6: hallucinated quote is rejected -------------------------
    halluc_text = "Water the plants"
    halluc_items = [
        {
            "kind": "task",
            "text": "Buy yacht",
            "detail": None,
            "quote": "buy a yacht",
            "confidence": 0.99,
            "matches": None,
            "due": None,
            "start": None,
            "end": None,
            "all_day": None,
            "location": None,
        }
    ]
    set_control(ocr={page_id: halluc_text, dst_page_id: dst_text}, items=halluc_items)
    bridge_before = stub_count("bridge")
    completion_before = completion_count()
    opc("reprocess", file_id, "ocr")
    wait_completion(completion_before + 1)
    wait_journal("extracted item rejected", 1)
    wait_settled(completion_before + 1)
    assert stub_count("bridge") == bridge_before + 1, stub_tail()
    rejected_line = next(
        line for line in bridge_journal().splitlines()
        if "extracted item rejected" in line
    )
    assert 'reason="quote does not appear in the page text"' in rejected_line, rejected_line
    assert halluc_text not in rejected_line, rejected_line
    assert "buy a yacht" not in rejected_line, rejected_line
    assert len(tasks()) == 1, tasks()
    assert all(task["title"] != "Buy yacht" for task in tasks())
    assert len(caldav("events", calendar_href)) == 2
    assert len(caldav("todos", task_list_href)) == 1
    print("SCENARIO 6 PASS: rejected log line contains no page text:", rejected_line)

    # --- Scenario 7: an empty extraction writes nothing ---------------------
    empty_text = "Nothing to do today"
    set_control(ocr={page_id: empty_text, dst_page_id: dst_text}, items=[])
    bridge_before = stub_count("bridge")
    completion_before = completion_count()
    opc("reprocess", file_id, "ocr")
    wait_completion(completion_before + 1)
    wait_settled(completion_before + 1)
    assert stub_count("bridge") == bridge_before + 1, stub_tail()
    assert len(tasks()) == 1, tasks()
    assert len(caldav("events", calendar_href)) == 2
    assert len(caldav("todos", task_list_href)) == 1
    assert state_rows("select count(*) from items where text = 'Call plumber'") == "1"
    print("SCENARIO 7 PASS: empty extraction wrote nothing")

    # --- Scenario 8: downtime recovery from the saved cursor ----------------
    machine.succeed("systemctl stop supernote-bridge.service")
    machine.fail("systemctl is-active --quiet supernote-bridge.service")
    completion_before = completion_count()
    bridge_before = stub_count("bridge")
    recover_text = "Renew passport Friday 10am"
    recover_items = [
        {
            "kind": "task",
            "text": "Renew passport",
            "detail": None,
            "quote": "Renew passport Friday 10am",
            "confidence": 0.94,
            "matches": None,
            "due": None,
            "start": None,
            "end": None,
            "all_day": None,
            "location": None,
        }
    ]
    set_control(ocr={page_id: recover_text, dst_page_id: dst_text}, items=recover_items)
    giveups_before = opc_giveup_count("note.processing_completed")
    opc("reprocess", file_id, "ocr")
    wait_transcript(file_id, recover_text)
    wait_opc_completion(file_id)
    wait_opc_webhook_giveup("note.processing_completed", giveups_before + 1)
    assert completion_count() == completion_before, bridge_journal()
    machine.succeed("systemctl start supernote-bridge.service")
    machine.wait_for_unit("supernote-bridge.service")
    machine.wait_until_succeeds("curl -fsS http://127.0.0.1:18090/healthz", timeout=30)
    wait_completion(completion_before + 1)
    wait_settled(completion_before + 1)
    wait_task("Renew passport", 1)
    wait_collection_objects("todos", task_list_href, 2)
    assert stub_count("bridge") == bridge_before + 1, stub_tail()
    recovered_tasks = tasks()
    assert len(recovered_tasks) == 2, recovered_tasks
    assert sum(1 for task in recovered_tasks if task["title"] == "Renew passport") == 1
    assert len(caldav("events", calendar_href)) == 2
    assert len(caldav("todos", task_list_href)) == 2
    print("SCENARIO 8 PASS: missed page recovered exactly once from the saved cursor")

    # --- Scenario 9: wrong webhook signature --------------------------------
    accepted_before = journal_count("webhook accepted")
    bridge_before = stub_count("bridge")
    status = machine.succeed("python3 /etc/e2e/webhook.py").strip()
    assert status == "401", status
    assert journal_count("webhook accepted") == accepted_before, bridge_journal()
    assert stub_count("bridge") == bridge_before, stub_tail()
    assert len(tasks()) == 2
    assert len(caldav("events", calendar_href)) == 2
    assert len(caldav("todos", task_list_href)) == 2
    print("SCENARIO 9 PASS: wrong signature returned", status, "and triggered nothing")

    # --- Scenario 10: resource and hardening checks -------------------------
    machine.succeed("systemctl is-active --quiet supernote-bridge.service")
    errors = [
        line for line in bridge_journal().splitlines()
        if "level=ERROR" in line
    ]
    assert errors == [], errors
    assert state_rows("select version from schema_version") == "6", state_rows(
        "select version from schema_version"
    )
    hardening = machine.succeed(
        "systemctl show supernote-bridge.service "
        "-p DynamicUser -p ProtectSystem -p NoNewPrivileges"
    )
    assert "DynamicUser=yes" in hardening, hardening
    assert "ProtectSystem=strict" in hardening, hardening
    assert "NoNewPrivileges=yes" in hardening, hardening
    machine.succeed("test \"$(stat -c %a /var/lib/supernote-bridge/state.db)\" = 600")
    machine.succeed("test \"$(stat -c %a /var/lib/supernote-bridge/proposals.jsonl)\" = 600")
    machine.succeed("test \"$(stat -Lc %a /var/lib/supernote-bridge)\" = 700")
    assert len(tasks()) == 2
    assert len(caldav("events", calendar_href)) == 2
    assert len(caldav("todos", task_list_href)) == 2
    print(
        "SCENARIO 10 PASS: unit active and hardened, schema 3, no bridge ERROR lines; "
        "proposals at /var/lib/supernote-bridge/proposals.jsonl",
    )
    print("ALL SCENARIOS PASS")

  '';
}
