#!/usr/bin/env python3
"""POST a webhook body to the bridge with a deliberately wrong signature.

Environment:
    BRIDGE_WEBHOOK_URL      default http://127.0.0.1:18090/webhook
    BRIDGE_WEBHOOK_SECRET   the real secret; the helper signs with a wrong one

Prints the HTTP status code. Used to prove the bridge rejects a forged event
before it reaches catch-up.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import sys
import urllib.error
import urllib.request

URL = os.environ.get("BRIDGE_WEBHOOK_URL", "http://127.0.0.1:18090/webhook")
SECRET = os.environ.get("BRIDGE_WEBHOOK_SECRET", "not-the-real-secret").encode()


def main() -> None:
    body = json.dumps({"eventType": "note.processing_completed"}).encode()
    signature = hmac.new(b"wrong-secret", body, hashlib.sha256).hexdigest()
    request = urllib.request.Request(URL, data=body, method="POST")
    request.add_header("Content-Type", "application/json")
    request.add_header("X-Supernote-Signature", "sha256=" + "0" * 64)
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            print(response.status)
    except urllib.error.HTTPError as error:
        print(error.code)


if __name__ == "__main__":
    main()
