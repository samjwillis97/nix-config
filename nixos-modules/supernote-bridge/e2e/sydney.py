#!/usr/bin/env python3
"""Print the UTC iCalendar timestamp for a wall time in Australia/Sydney.

The expectation is derived from Python's zoneinfo database in the test VM,
independently of the bridge's Go time handling.
"""

from __future__ import annotations

import sys
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


def sydney() -> ZoneInfo:
    try:
        return ZoneInfo("Australia/Sydney")
    except ZoneInfoNotFoundError:
        with open("/etc/zoneinfo/Australia/Sydney", "rb") as handle:
            return ZoneInfo.from_file(handle, key="Australia/Sydney")


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: sydney.py <local YYYY-MM-DDTHH:MM>")
    local = datetime.fromisoformat(sys.argv[1]).replace(tzinfo=sydney())
    print(local.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ"))


if __name__ == "__main__":
    main()
