#!/usr/bin/env python3
"""Assertions over a captured supernote-bridge journal.

Usage:
    journal.py settled <journal-file> <completion-count>

Exit 0 when the journal contains at least `completion-count`
`event_type=note.processing_completed` lines and the last `task sync
completed` line comes after the last required completion line. Because the
bridge runs catch-up and periodic jobs on one goroutine, a task-sync line
after the completion line proves the completion handler finished.
"""

from __future__ import annotations

import sys


def main() -> None:
    if len(sys.argv) != 4 or sys.argv[1] != "settled":
        raise SystemExit(__doc__)
    with open(sys.argv[2], encoding="utf-8") as handle:
        lines = handle.read().splitlines()
    expected = int(sys.argv[3])
    completions = [
        index
        for index, line in enumerate(lines)
        if 'msg="processing notebook event"' in line
        and "event_type=note.processing_completed" in line
    ]
    syncs = [
        index
        for index, line in enumerate(lines)
        if "task sync completed" in line
    ]
    if len(completions) < expected:
        raise SystemExit(1)
    if not syncs or syncs[-1] <= completions[expected - 1]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
