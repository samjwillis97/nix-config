#!/usr/bin/env python3
"""OpenAI-compatible stub for OPC and supernote-bridge in the e2e VM.

Both the real Open Private Cloud container (over the Podman gateway) and the
real supernote-bridge process (over loopback) call this server. Requests are
classified by shape:

* an image_url content part is OPC's page OCR call;
* the bridge's system prompt identifies the bridge's extraction call;
* OPC's summary call uses a json_schema response_format and the notebook
  summarisation prompt;
* /v1/embeddings is OPC's embedding call.

Everything the test controls lives in /var/lib/stub-llm/control.json:

    {
      "ocr": {"P20260928...": "transcript text"},
      "ocr_default": "fallback text",
      "bridge_items": [ ... ],
      "summary_segments": [ ... ],
      "embedding": [0.1, 0.2, ...]
    }

Each request is appended as one JSON line to
/var/lib/stub-llm/requests.log. Image bytes and the bridge system prompt are
not logged; the bridge's user prompt (page text and existing items) is logged
so a failing run shows what the bridge sent.
"""

from __future__ import annotations

import json
import os
import re
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

STATE_DIR = os.environ.get("STUB_LLM_STATE_DIR", "/var/lib/stub-llm")
CONTROL_FILE = os.path.join(STATE_DIR, "control.json")
REQUESTS_FILE = os.path.join(STATE_DIR, "requests.log")
PORT = int(os.environ.get("STUB_LLM_PORT", "18080"))

PAGE_ID_RE = re.compile(r"Page ID:\s*(\S+)")
SUMMARY_MARKER = "Notebook Summarization Guidelines"
BRIDGE_MARKER = "You extract tasks and calendar events"

DEFAULT_EMBEDDING = [0.11, 0.22, 0.33, 0.44, 0.55, 0.66, 0.77, 0.88]
DEFAULT_SUMMARY = [
    {
        "date_range": "2026-09-28",
        "summary": "- Stub summary for the page.",
        "extracted_dates": ["2026-09-28"],
        "page_refs": [1],
    }
]

_log_lock = threading.Lock()


def load_control() -> dict:
    try:
        with open(CONTROL_FILE, encoding="utf-8") as handle:
            return json.load(handle)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def record(entry: dict) -> None:
    line = json.dumps(entry, ensure_ascii=False, sort_keys=True)
    with _log_lock:
        with open(REQUESTS_FILE, "a", encoding="utf-8") as handle:
            handle.write(line + "\n")


def message_texts(messages: list) -> tuple[str, str]:
    """Return (system text, user text) with image parts omitted."""
    system = ""
    user = ""
    for message in messages:
        role = message.get("role", "")
        content = message.get("content", "")
        if isinstance(content, str):
            text = content
        else:
            text = "\n".join(
                part.get("text", "")
                for part in content
                if isinstance(part, dict) and part.get("type") == "text"
            )
        if role == "system" and not system:
            system = text
        elif role == "user" and not user:
            user = text
    return system, user


def has_image(messages: list) -> bool:
    for message in messages:
        content = message.get("content", "")
        if isinstance(content, list) and any(
            isinstance(part, dict) and part.get("type") == "image_url"
            for part in content
        ):
            return True
    return False


def completion(content: str) -> dict:
    return {
        "id": "stub-completion",
        "object": "chat.completion",
        "created": 0,
        "model": "stub-model",
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": content},
                "finish_reason": "stop",
            }
        ],
        "usage": {
            "prompt_tokens": 1,
            "completion_tokens": 1,
            "total_tokens": 2,
        },
    }


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write("stub-llm: " + (fmt % args) + "\n")
        sys.stderr.flush()

    def send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path == "/v1/models":
            self.send_json(
                200,
                {
                    "object": "list",
                    "data": [
                        {"id": "stub-ocr", "object": "model"},
                        {"id": "stub-summary", "object": "model"},
                        {"id": "stub-embed", "object": "model"},
                        {"id": "stub-model", "object": "model"},
                    ],
                },
            )
            return
        self.send_error(404)

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        try:
            request = json.loads(self.rfile.read(length) or b"{}")
        except json.JSONDecodeError as error:
            self.send_json(400, {"error": {"message": f"invalid JSON: {error}"}})
            return

        if self.path == "/v1/embeddings":
            self.handle_embedding(request)
            return
        if self.path == "/v1/chat/completions":
            self.handle_chat(request)
            return
        self.send_error(404)

    def handle_embedding(self, request: dict) -> None:
        control = load_control()
        vector = control.get("embedding", DEFAULT_EMBEDDING)
        text = request.get("input", "")
        record(
            {
                "kind": "embedding",
                "model": request.get("model"),
                "input": text,
                "vector_length": len(vector),
            }
        )
        self.send_json(
            200,
            {
                "object": "list",
                "data": [{"object": "embedding", "index": 0, "embedding": vector}],
                "model": request.get("model"),
                "usage": {"prompt_tokens": 1, "total_tokens": 1},
            },
        )

    def handle_chat(self, request: dict) -> None:
        control = load_control()
        messages = request.get("messages") or []
        system, user = message_texts(messages)
        is_bridge = BRIDGE_MARKER in system
        is_ocr = has_image(messages)
        response_format = request.get("response_format") or {}
        is_summary = (
            response_format.get("type") == "json_schema"
            or SUMMARY_MARKER in user
        )

        if is_ocr:
            page_id = ""
            match = PAGE_ID_RE.search(user)
            if match:
                page_id = match.group(1)
            transcripts = control.get("ocr") or {}
            if page_id and page_id in transcripts:
                text = transcripts[page_id]
            elif "ocr_default" in control:
                text = control["ocr_default"]
            else:
                record(
                    {
                        "kind": "ocr-error",
                        "page_id": page_id,
                        "prompt": user[:2000],
                    }
                )
                self.send_json(
                    400,
                    {
                        "error": {
                            "message": f"no OCR transcript configured for page {page_id!r}"
                        }
                    },
                )
                return
            record(
                {
                    "kind": "ocr",
                    "page_id": page_id,
                    "model": request.get("model"),
                    "response": text,
                }
            )
            self.send_json(200, completion(text))
            return

        if is_bridge:
            items = control.get("bridge_items", [])
            text = json.dumps({"items": items}, ensure_ascii=False)
            record(
                {
                    "kind": "bridge",
                    "model": request.get("model"),
                    "user_prompt": user,
                    "response": text,
                }
            )
            self.send_json(200, completion(text))
            return

        if is_summary:
            segments = control.get("summary_segments", DEFAULT_SUMMARY)
            text = json.dumps({"segments": segments}, ensure_ascii=False)
            record(
                {
                    "kind": "summary",
                    "model": request.get("model"),
                    "prompt": user[:2000],
                    "response": text,
                }
            )
            self.send_json(200, completion(text))
            return

        record(
            {
                "kind": "unclassified",
                "model": request.get("model"),
                "system": system[:500],
                "user": user[:2000],
            }
        )
        self.send_json(
            400,
            {"error": {"message": "stub-llm: unclassified chat completion request"}},
        )


def main() -> None:
    os.makedirs(STATE_DIR, exist_ok=True)
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    sys.stderr.write(f"stub-llm listening on 0.0.0.0:{PORT}\n")
    sys.stderr.flush()
    server.serve_forever()


if __name__ == "__main__":
    main()
