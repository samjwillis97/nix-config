#!/usr/bin/env python3
"""Create a deterministic hand-written-style .note inside the OPC image.

Run this with the image's own Python, for example:

    podman exec supernote-opc python3 /tmp/make-note.py /data/e2e/DAILY.note spec.json

The spec is JSON:

    {
      "created_at": "2026-09-28T00:00:00+00:00",
      "seed": 0,
      "pages": [
        {"date": "2026-09-28T00:00:00+00:00", "markdown": "buy milk"},
        {"date": "2026-10-01T00:00:00+00:00", "markdown": "Call vet Thursday 2pm"}
      ]
    }

`style="handwriting"` puts simulated ink on MAINLAYER, so OPC's blank-page
detection (has_drawables) sends the page through OCR. The `upload_document
format="note"` MCP tool renders onto BGLAYER only, which OPC treats as blank.
"""

from __future__ import annotations

import json
import os
import sys
from datetime import datetime

from supernote.notebook import load_notebook
from supernote.notebook.author import NotebookAuthor


def parse(value: str) -> datetime:
    return datetime.fromisoformat(value)


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: make-note.py <output.note> <spec.json>")

    output, spec_path = sys.argv[1], sys.argv[2]
    with open(spec_path, encoding="utf-8") as handle:
        spec = json.load(handle)

    author = NotebookAuthor(
        equipment=spec.get("equipment", "N6"),
        seed=int(spec.get("seed", 0)),
        created_at=parse(spec["created_at"]),
    )
    for page in spec["pages"]:
        author.add_markdown(
            page["markdown"],
            style="handwriting",
            background="white",
            page_dates=[parse(page["date"])],
            auto_toc=False,
            extract_keywords=False,
        )

    parent = os.path.dirname(output)
    if parent:
        os.makedirs(parent, exist_ok=True)
    author.save(output)
    notebook = load_notebook(output)
    page_ids = [page.page_id for page in notebook.pages]
    print(json.dumps({"output": output, "pages": len(spec["pages"]), "page_ids": page_ids}))


if __name__ == "__main__":
    main()
