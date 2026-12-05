#!/usr/bin/env python3
"""Minimal Open Private Cloud REST and MCP client for the e2e test.

This is an observer/driver, not a mock: every command talks to the real OPC
container over its loopback-mapped HTTP and MCP ports. The MCP client speaks
the Streamable HTTP JSON-RPC transport and handles both JSON and SSE replies.

Environment:
    OPC_BASE         REST base URL (default http://127.0.0.1:19081)
    OPC_MCP_URL      MCP endpoint (default http://127.0.0.1:18081/mcp)
    OPC_EMAIL        admin account email
    OPC_PASSWORD     admin account plain password
    OPC_API_KEY_FILE file containing the sn_... API key (default
                     /var/lib/e2e/opc-api-key)

Commands:
    register
    create-key [name]
    reprocess <file_id> <task_type>
    upload-note <local_path> <directory> <file_name> <overwrite: true|false>
    list-tasks
    list-files <path>
    transcript <file_id>
    events [sync_token]
    call <tool> <json-arguments>
"""

from __future__ import annotations

import hashlib
import http.client
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

OPC_BASE = os.environ.get("OPC_BASE", "http://127.0.0.1:19081").rstrip("/")
OPC_MCP_URL = os.environ.get("OPC_MCP_URL", "http://127.0.0.1:18081/mcp")
OPC_EMAIL = os.environ.get("OPC_EMAIL", "admin@example.invalid")
OPC_PASSWORD = os.environ.get("OPC_PASSWORD", "bridge-test-password")
API_KEY_FILE = os.environ.get("OPC_API_KEY_FILE", "/var/lib/e2e/opc-api-key")

MCP_PROTOCOL_VERSION = "2025-06-18"


def rest(method: str, path: str, payload: dict | None = None, token: str | None = None) -> dict:
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(OPC_BASE + path, data=data, method=method)
    request.add_header("Content-Type", "application/json")
    if token:
        request.add_header("x-access-token", token)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            body = response.read()
    except urllib.error.HTTPError as error:
        body = error.read()
        raise SystemExit(
            f"OPC REST {method} {path}: HTTP {error.code}: {body.decode('utf-8', 'replace')}"
        ) from error
    if not body:
        return {}
    return json.loads(body)


def register() -> dict:
    return rest(
        "POST",
        "/api/user/register",
        {
            "email": OPC_EMAIL,
            "password": hashlib.md5(OPC_PASSWORD.encode()).hexdigest(),
            "userName": "Bridge E2E",
        },
    )


def login() -> str:
    rest("POST", "/api/user/query/token", {})
    challenge = rest(
        "POST", "/api/official/user/query/random/code", {"account": OPC_EMAIL}
    )
    digest = hashlib.sha256(
        (
            hashlib.md5(OPC_PASSWORD.encode()).hexdigest()
            + challenge["randomCode"]
        ).encode()
    ).hexdigest()
    response = rest(
        "POST",
        "/api/official/user/account/login/new",
        {
            "account": OPC_EMAIL,
            "password": digest,
            "timestamp": challenge["timestamp"],
            "loginMethod": "2",
        },
    )
    token = response.get("token")
    if not token:
        raise SystemExit(f"OPC login did not return a token: {response}")
    return token


def create_key(name: str) -> None:
    token = login()
    response = rest("POST", "/api/extended/keys", {"name": name}, token=token)
    key = response.get("key", "")
    if not key.startswith("sn_"):
        raise SystemExit(f"OPC returned no API key: {response}")
    directory = os.path.dirname(API_KEY_FILE)
    if directory:
        os.makedirs(directory, exist_ok=True)
    with open(API_KEY_FILE, "w", encoding="utf-8") as handle:
        handle.write(key + "\n")
    os.chmod(API_KEY_FILE, 0o400)
    print(json.dumps({"created": True, "id": response.get("id"), "prefix": key[:11]}))


def read_api_key() -> str:
    with open(API_KEY_FILE, encoding="utf-8") as handle:
        key = handle.read().strip()
    if not key:
        raise SystemExit(f"empty OPC API key file {API_KEY_FILE}")
    return key


def mcp_post(payload: dict, session_id: str | None, protocol: str | None) -> tuple[dict, str | None, str | None]:
    parsed = urllib.parse.urlsplit(OPC_MCP_URL)
    connection = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=120)
    body = json.dumps(payload).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        "Authorization": "Bearer " + read_api_key(),
    }
    if session_id:
        headers["Mcp-Session-Id"] = session_id
    if protocol:
        headers["MCP-Protocol-Version"] = protocol
    connection.request("POST", parsed.path or "/mcp", body=body, headers=headers)
    response = connection.getresponse()
    new_session = response.getheader("Mcp-Session-Id") or session_id
    content_type = response.getheader("Content-Type", "")
    if response.status >= 400:
        detail = response.read().decode("utf-8", "replace")
        connection.close()
        raise SystemExit(f"MCP HTTP {response.status}: {detail}")

    expected_id = payload.get("id")
    if "text/event-stream" in content_type:
        data_lines: list[str] = []
        while True:
            raw = response.fp.readline()
            if not raw:
                break
            line = raw.decode("utf-8", "replace").rstrip("\r\n")
            if line == "":
                if data_lines:
                    message = json.loads("\n".join(data_lines))
                    data_lines = []
                    if expected_id is None or message.get("id") == expected_id:
                        connection.close()
                        return message, new_session, protocol
                continue
            if line.startswith(":"):
                continue
            field, _, value = line.partition(":")
            if field == "data":
                data_lines.append(value.lstrip())
        connection.close()
        raise SystemExit("MCP SSE stream ended without a matching response")

    raw = response.read()
    connection.close()
    if not raw:
        return {}, new_session, protocol
    message = json.loads(raw)
    return message, new_session, protocol


def mcp_call(tool: str, arguments: dict) -> dict:
    initialize = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": {"name": "supernote-bridge-e2e", "version": "1.0"},
        },
    }
    message, session, protocol = mcp_post(initialize, None, None)
    if "error" in message:
        raise SystemExit(f"MCP initialize failed: {message['error']}")
    protocol = (message.get("result") or {}).get("protocolVersion") or MCP_PROTOCOL_VERSION
    notify = {
        "jsonrpc": "2.0",
        "method": "notifications/initialized",
    }
    mcp_post(notify, session, protocol)
    call = {
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": {"name": tool, "arguments": arguments},
    }
    message, _, _ = mcp_post(call, session, protocol)
    if "error" in message:
        raise SystemExit(f"MCP {tool} failed: {message['error']}")
    result = message.get("result") or {}
    if result.get("isError"):
        raise SystemExit(f"MCP {tool} returned isError: {result}")
    structured = result.get("structuredContent")
    if structured is not None:
        return structured
    text = "\n".join(
        block.get("text", "")
        for block in result.get("content", [])
        if block.get("type") == "text"
    )
    if not text:
        raise SystemExit(f"MCP {tool} returned no payload: {result}")
    return json.loads(text)


def upload_note(local: str, directory: str, name: str, overwrite: bool) -> dict:
    size = os.path.getsize(local)
    with open(local, "rb") as handle:
        data = handle.read()
    md5 = hashlib.md5(data).hexdigest()
    ticket = mcp_call(
        "create_upload_url",
        {
            "directory_path": directory,
            "file_name": name,
            "expected_md5": md5,
            "expected_size": size,
            "overwrite": overwrite,
            "reason": "supernote-bridge-e2e",
        },
    )
    if not ticket.get("success"):
        raise SystemExit(f"create_upload_url failed: {ticket}")
    signed = urllib.parse.urlsplit(ticket["upload_url"])
    base = urllib.parse.urlsplit(OPC_BASE)
    upload_url = urllib.parse.urlunsplit(
        (base.scheme, base.netloc, signed.path, signed.query, "")
    )
    request = urllib.request.Request(upload_url, data=data, method="PUT")
    request.add_header("Content-Type", "application/octet-stream")
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            payload = json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as error:
        body = error.read()
        raise SystemExit(
            f"upload PUT: HTTP {error.code}: {body.decode('utf-8', 'replace')}"
        ) from error
    return payload


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    command = sys.argv[1]
    if command == "register":
        print(json.dumps(register()))
    elif command == "create-key":
        name = sys.argv[2] if len(sys.argv) > 2 else "supernote-bridge-e2e"
        create_key(name)
    elif command == "reprocess":
        if len(sys.argv) != 4:
            raise SystemExit("usage: opc-api.py reprocess <file_id> <task_type>")
        token = login()
        response = rest(
            "POST",
            "/api/admin/reprocess",
            {"task_type": sys.argv[3], "file_id": int(sys.argv[2])},
            token=token,
        )
        print(json.dumps(response))
    elif command == "upload-note":
        if len(sys.argv) != 6:
            raise SystemExit(
                "usage: opc-api.py upload-note <local_path> <directory> <file_name> <overwrite>"
            )
        overwrite = sys.argv[5].strip().lower() in ("1", "true", "yes")
        print(json.dumps(upload_note(sys.argv[2], sys.argv[3], sys.argv[4], overwrite)))
    elif command == "list-tasks":
        payload = mcp_call("list_tasks", {"include_completed": True})
        print(json.dumps(payload.get("tasks", [])))
    elif command == "list-files":
        if len(sys.argv) != 3:
            raise SystemExit("usage: opc-api.py list-files <path>")
        payload = mcp_call("list_files", {"path": sys.argv[2]})
        print(json.dumps(payload.get("items", [])))
    elif command == "transcript":
        if len(sys.argv) != 3:
            raise SystemExit("usage: opc-api.py transcript <file_id>")
        payload = mcp_call("get_notebook_transcript", {"file_id": sys.argv[2]})
        print(json.dumps(payload.get("transcript")))
    elif command == "events":
        arguments = {"event_types": ["note.*"], "limit": 200}
        if len(sys.argv) > 2:
            arguments["sync_token"] = sys.argv[2]
        print(json.dumps(mcp_call("list_events", arguments)))
    elif command == "call":
        if len(sys.argv) != 4:
            raise SystemExit("usage: opc-api.py call <tool> <json-arguments>")
        print(json.dumps(mcp_call(sys.argv[2], json.loads(sys.argv[3]))))
    else:
        raise SystemExit(f"unknown command: {command}")


if __name__ == "__main__":
    main()
