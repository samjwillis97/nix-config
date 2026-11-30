"""Tests for the supernote-epub-css EPUB CSS injection tool."""

import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.dirname(__file__))

import supernote_epub_css as tool  # noqa: E402

CSS = "html, body { font-size: 16pt; }"

CH1 = """<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>Chapter 1</title><link rel="stylesheet" type="text/css" href="main.css"/></head>
<body><p>Hello</p></body>
</html>
"""

CH2_HEADLESS = """<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><body><p>No head here</p></body></html>
"""

OPF = """<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  <metadata/>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="css" href="main.css" media-type="text/css"/>
  </manifest>
  <spine><itemref idref="ch1"/></spine>
</package>
"""


class FakeDatabase:
    """In-memory stand-in recording updates, mirroring CloudDatabase."""

    def __init__(self, rows):
        self.rows = rows  # {file_name: [(id, md5, size), ...]}
        self.updates = []

    def find_file_rows(self, file_name):
        return list(self.rows.get(file_name, []))

    def update_file(self, file_id, md5_value, size):
        self.updates.append((file_id, md5_value, size))
        for rows in self.rows.values():
            for index, (row_id, _md5, _size) in enumerate(rows):
                if row_id == file_id:
                    rows[index] = (row_id, md5_value, size)


def make_epub(path, headless=False):
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr(
            zipfile.ZipInfo("mimetype"), "application/epub+zip",
            zipfile.ZIP_STORED,
        )
        archive.writestr("META-INF/container.xml", "<container/>")
        archive.writestr("OEBPS/content.opf", OPF)
        archive.writestr("OEBPS/ch1.xhtml", CH1)
        if headless:
            archive.writestr("OEBPS/ch2.xhtml", CH2_HEADLESS)
        archive.writestr("OEBPS/main.css", "body { margin: 0; }")


class InjectionTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.inbox = os.path.join(self.tmp, "sam@example", "Supernote", "INBOX")
        os.makedirs(self.inbox)

    def test_injection_rewrites_documents_opf_and_css(self):
        path = os.path.join(self.inbox, "book-a.epub")
        make_epub(path)
        md5_before = tool.file_md5(path)

        tool.process_file(path, CSS, FakeDatabase({}), False, lambda *_: None)

        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
            self.assertEqual(names[0], "mimetype")
            self.assertEqual(
                archive.getinfo("mimetype").compress_type,
                zipfile.ZIP_STORED,
            )
            ch1 = archive.read("OEBPS/ch1.xhtml").decode()
            self.assertIn('href="../supernote-auto.css"', ch1)
            self.assertLess(ch1.index("supernote-auto.css"), ch1.index("</head>"))
            self.assertIn('href="main.css"', ch1)  # existing links untouched
            opf = archive.read("OEBPS/content.opf").decode()
            self.assertIn('id="supernote-auto-css"', opf)
            self.assertEqual(
                archive.read("supernote-auto.css").decode(), CSS
            )
            self.assertEqual(
                archive.read("OEBPS/main.css").decode(), "body { margin: 0; }"
            )
            self.assertIn(tool.MARKER, names)
        self.assertNotEqual(tool.file_md5(path), md5_before)
        self.assertNotEqual(
            stat.S_IMODE(os.stat(path).st_mode), 0
        )

    def test_injection_is_idempotent(self):
        path = os.path.join(self.inbox, "book-a.epub")
        make_epub(path)
        tool.process_file(path, CSS, FakeDatabase({}), False, lambda *_: None)
        md5_after_first = tool.file_md5(path)
        # The already-processed file still gets reconciled against the
        # database (the repair path), so hand over a consistent row.
        db = FakeDatabase(
            {
                "book-a.epub": [
                    (1, tool.file_md5(path), os.path.getsize(path))
                ]
            }
        )

        messages = []
        tool.process_file(path, CSS, db, False, messages.append)

        self.assertEqual(tool.file_md5(path), md5_after_first)
        self.assertEqual(
            messages,
            [
                f"already-processed {path}",
                f"in-sync {path}",
            ],
        )
        self.assertEqual(db.updates, [])

    def test_headless_document_still_gets_the_link(self):
        path = os.path.join(self.inbox, "book-b.epub")
        make_epub(path, headless=True)
        tool.process_file(path, CSS, FakeDatabase({}), False, lambda *_: None)
        with zipfile.ZipFile(path) as archive:
            ch2 = archive.read("OEBPS/ch2.xhtml").decode()
        self.assertIn("supernote-auto.css", ch2)
        self.assertLess(ch2.index("<html"), ch2.index("supernote-auto.css"))

    def test_walk_only_touches_inbox_epubs(self):
        make_epub(os.path.join(self.inbox, "book.epub"))
        other = os.path.join(self.tmp, "sam@example", "Supernote", "Document")
        os.makedirs(other)
        make_epub(os.path.join(other, "stray.epub"))
        with open(os.path.join(self.inbox, "notes.txt"), "w") as handle:
            handle.write("keep me")
        os.makedirs(os.path.join(self.inbox, ".hidden"))
        with open(os.path.join(self.inbox, ".hidden", "x"), "w") as handle:
            pass

        found = sorted(
            os.path.relpath(p, self.tmp)
            for p in tool.iter_inbox_epubs(self.tmp)
        )
        self.assertEqual(found, ["sam@example/Supernote/INBOX/book.epub"])

    def test_unready_file_is_deferred(self):
        path = os.path.join(self.inbox, "partial.epub")
        with open(path, "wb") as handle:
            handle.write(b"PK\x03\x04not a complete zip")

        messages = []
        tool.process_file(path, CSS, FakeDatabase({}), False, messages.append)

        self.assertTrue(messages[0].startswith("unready "))
        with open(path, "rb") as handle:
            self.assertTrue(handle.read().startswith(b"PK"))


class ReconcileTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.inbox = os.path.join(self.tmp, "user", "Supernote", "INBOX")
        os.makedirs(self.inbox)
        self.path = os.path.join(self.inbox, "book.epub")
        make_epub(self.path)
        self.pre_md5 = tool.file_md5(self.path)
        self.pre_size = os.path.getsize(self.path)
        tool.process_file(self.path, CSS, FakeDatabase({}), False, lambda *_: None)
        self.post_md5 = tool.file_md5(self.path)
        self.post_size = os.path.getsize(self.path)

    def update(self, db):
        return tool.reconcile(
            self.path, db, self.pre_md5, self.post_md5, self.post_size,
            lambda file_id: db.update_file(file_id, self.post_md5, self.post_size),
        )

    def test_row_matching_stale_content_is_updated(self):
        db = FakeDatabase({"book.epub": [(7, self.pre_md5, self.pre_size)]})
        self.assertEqual(self.update(db), "updated")
        self.assertEqual(db.updates, [(7, self.post_md5, self.post_size)])

    def test_consistent_row_is_left_alone(self):
        db = FakeDatabase({"book.epub": [(7, self.post_md5, self.post_size)]})
        self.assertEqual(self.update(db), "in-sync")
        self.assertEqual(db.updates, [])

    def test_single_mismatched_row_is_updated(self):
        db = FakeDatabase({"book.epub": [(9, "somewrongmd5", 123)]})
        self.assertEqual(self.update(db), "updated")
        self.assertEqual(db.updates, [(9, self.post_md5, self.post_size)])

    def test_missing_row_is_reported_for_retry(self):
        db = FakeDatabase({})
        self.assertEqual(self.update(db), "unknown-file")
        self.assertEqual(db.updates, [])

    def test_duplicate_names_with_stale_match_are_disambiguated(self):
        db = FakeDatabase(
            {
                "book.epub": [
                    (3, self.pre_md5, self.pre_size),
                    (4, self.pre_md5, self.pre_size),
                ]
            }
        )
        self.assertEqual(self.update(db), "updated")
        self.assertEqual(
            db.updates,
            [
                (3, self.post_md5, self.post_size),
                (4, self.post_md5, self.post_size),
            ],
        )

    def test_duplicate_names_without_match_are_ambiguous(self):
        db = FakeDatabase(
            {
                "book.epub": [
                    (3, "othermd5", 1),
                    (4, "othermd5", 2),
                ]
            }
        )
        self.assertEqual(self.update(db), "ambiguous")
        self.assertEqual(db.updates, [])

    def test_dry_run_touches_nothing(self):
        # setUp already processed book.epub; use a fresh file here.
        path = os.path.join(self.inbox, "fresh.epub")
        make_epub(path)
        md5_before = tool.file_md5(path)
        messages = []
        tool.process_file(path, CSS, tool.NullDatabase(), True, messages.append)
        self.assertEqual(messages, [f"would-inject {path}"])
        self.assertEqual(tool.file_md5(path), md5_before)


class CommandLineTestCase(unittest.TestCase):
    """End-to-end run against a stub OCI runtime acting as MariaDB."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.inbox = os.path.join(self.tmp, "user", "Supernote", "INBOX")
        os.makedirs(self.inbox)
        self.state = os.path.join(self.tmp, "db-state.json")
        self.runtime_log = os.path.join(self.tmp, "runtime-log.txt")
        self.runtime = os.path.join(self.tmp, "fake-runtime")
        # /usr/bin/env does not exist in the Nix build sandbox, so the
        # wrapper finds python3 through PATH with /bin/sh.
        stub = os.path.join(self.tmp, "fake-mariadb.py")
        with open(self.runtime, "w") as handle:
            handle.write(f'#!/bin/sh\nexec python3 "{stub}" "$@"\n')
        with open(stub, "w") as handle:
            handle.write(
                "import json, os, sys\n"
                "state_path = os.environ['FAKE_DB_STATE']\n"
                "log_path = os.environ['FAKE_RUNTIME_LOG']\n"
                "argv = sys.argv[1:]\n"
                "assert argv[:3] == ['exec', '-i', 'supernote-mariadb'], argv\n"
                "shell = argv[argv.index('-c') + 1]\n"
                "assert '/run/supernote-environment' in shell\n"
                "query = sys.stdin.read()\n"
                "with open(log_path, 'a') as log:\n"
                "    log.write(query)\n"
                "state = json.load(open(state_path))\n"
                "select = query.lower().startswith('select')\n"
                "name = query.split(\"'\")[1]\n"
                "rows = state.get(name, [])\n"
                "if select:\n"
                "    for row_id, md5_value, size in rows:\n"
                "        print(f'{row_id}\\t{md5_value}\\t{size}')\n"
                "else:\n"
                "    target = int(query.split('id = ')[1].rstrip(';'))\n"
                "    md5_value = query.split(\"md5 = '\")[1].split(\"'\")[0]\n"
                "    size = int(query.split('size = ')[1].split(' ')[0])\n"
                "    for rows in state.values():\n"
                "        for index, (row_id, _m, _s) in enumerate(rows):\n"
                "            if row_id == target:\n"
                "                rows[index] = [row_id, md5_value, size]\n"
                "    json.dump(state, open(state_path, 'w'))\n"
            )
        os.chmod(self.runtime, 0o755)

    def run_cli(self, *extra):
        env = dict(
            os.environ,
            FAKE_DB_STATE=self.state,
            FAKE_RUNTIME_LOG=self.runtime_log,
        )
        return subprocess.run(
            [
                sys.executable,
                os.path.join(os.path.dirname(__file__), "supernote_epub_css.py"),
                "--data-dir",
                self.tmp,
                "--css",
                CSS,
                "--container-runtime",
                self.runtime,
                *extra,
            ],
            capture_output=True,
            text=True,
            env=env,
        )

    def test_run_injects_and_updates_database_row(self):
        path = os.path.join(self.inbox, "book.epub")
        make_epub(path)
        pre_md5 = tool.file_md5(path)
        with open(self.state, "w") as handle:
            json.dump({"book.epub": [[5, pre_md5, os.path.getsize(path)]]}, handle)

        result = self.run_cli()
        self.assertEqual(
            result.returncode,
            0,
            f"stderr:\n{result.stderr}\nstdout:\n{result.stdout}",
        )
        self.assertIn(f"injected {path}", result.stdout)
        self.assertIn(
            "updated",
            result.stdout,
            f"stderr:\n{result.stderr}\nstdout:\n{result.stdout}",
        )
        state = json.load(open(self.state))
        self.assertEqual(
            state["book.epub"],
            [[5, tool.file_md5(path), os.path.getsize(path)]],
        )

        # A second run reconciles to in-sync and issues no further UPDATE.
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"in-sync {path}", result.stdout)
        with open(self.runtime_log) as handle:
            log = handle.read()
        self.assertEqual(log.lower().count("update f_user_file"), 1)

    def test_missing_row_produces_warning(self):
        path = os.path.join(self.inbox, "lonely.epub")
        make_epub(path)
        with open(self.state, "w") as handle:
            json.dump({}, handle)
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("warning: sync metadata unknown-file", result.stdout)

    def test_dry_run_reports_without_changes(self):
        path = os.path.join(self.inbox, "book.epub")
        make_epub(path)
        md5_before = tool.file_md5(path)
        result = self.run_cli("--dry-run")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("would-inject", result.stdout)
        self.assertEqual(tool.file_md5(path), md5_before)
        self.assertFalse(os.path.exists(self.runtime_log))


if __name__ == "__main__":
    unittest.main()
