"""Inject CSS into every EPUB file synced to a Supernote private cloud INBOX.

The Supernote private cloud stores synced files on the host at
``<data-dir>/<account>/Supernote/INBOX/<file>.epub`` and tracks each file in
the ``f_user_file`` MariaDB table (md5 and size), which is what devices
compare during synchronisation. Rewriting an EPUB on disk therefore has to be
followed by an update to that row, otherwise the device never pulls the
modified file.

For each EPUB under an ``INBOX`` directory this tool:

1. skips files that already carry the marker member (idempotent re-runs),
2. rewrites the zip, adding the stylesheet, a ``<link>`` in every content
   document, and a manifest entry in the OPF package (``mimetype`` stays
   first and uncompressed so the archive remains a valid EPUB),
3. reconciles the ``f_user_file`` row with the new md5 and size.

All writes go to a temporary file in the same directory and are renamed
atomically, so a crash never leaves a truncated EPUB.
"""

import argparse
import hashlib
import os
import re
import subprocess
import sys
import tempfile
import zipfile

MARKER = "META-INF/supernote-css-auto"
CSS_NAME = "supernote-auto.css"
DOC_EXTS = (".xhtml", ".html", ".htm")


def inject_css(css: str):
    """Build the zip rewriting function for one stylesheet."""
    css_bytes = css.encode("utf-8")
    link = '<link rel="stylesheet" type="text/css" href="../%s"/>\n' % CSS_NAME
    manifest = (
        '<item id="supernote-auto-css" href="../%s" '
        'media-type="text/css"/>\n' % CSS_NAME
    )

    def transform_doc(data: bytes) -> bytes:
        # Link placement: before </head>, or right after <html ...> when the
        # document has no head (rare in practice).
        text = data.decode("utf-8", errors="replace")
        if re.search(r"</head\s*>", text, flags=re.I):
            text = re.sub(
                r"(</head\s*>)", link + r"\1", text, count=1, flags=re.I
            )
        elif re.search(r"<html[^>]*>", text, flags=re.I | re.S):
            text = re.sub(
                r"(<html[^>]*>)", r"\1\n" + link, text, count=1,
                flags=re.I | re.S,
            )
        else:
            return data  # not recognisable markup; leave untouched
        return text.encode("utf-8")

    def transform_opf(data: bytes) -> bytes:
        text = data.decode("utf-8", errors="replace")
        match = re.search(r"<manifest[^>]*>", text, flags=re.I)
        if not match or "supernote-auto-css" in text:
            return data
        text = text[: match.end()] + "\n" + manifest + text[match.end():]
        return text.encode("utf-8")

    def rewrite(src: str, dst: str) -> bool:
        """Write src to dst with the stylesheet injected.

        Returns False when the source was already processed and dst was not
        created.
        """
        with zipfile.ZipFile(src, "r") as zin:
            if MARKER in zin.namelist():
                return False
            with zipfile.ZipFile(dst, "w") as zout:
                for info in zin.infolist():
                    data = zin.read(info.filename)
                    if info.filename == "mimetype":
                        # The mimetype member must stay first and unstored.
                        entry = zipfile.ZipInfo("mimetype")
                        entry.compress_type = zipfile.ZIP_STORED
                        zout.writestr(entry, data)
                        continue
                    lower = info.filename.lower()
                    if lower.endswith(DOC_EXTS):
                        data = transform_doc(data)
                    elif lower.endswith(".opf"):
                        data = transform_opf(data)
                    zout.writestr(info.filename, data)
                zout.writestr(
                    MARKER, "css injected by supernote-epub-css\n"
                )
                zout.writestr(CSS_NAME, css_bytes)
        return True

    return rewrite


def file_md5(path: str) -> str:
    digest = hashlib.md5()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def has_marker(path: str) -> bool:
    try:
        with zipfile.ZipFile(path, "r") as archive:
            return MARKER in archive.namelist()
    except zipfile.BadZipFile:
        return False


def escape_sql(value: str) -> str:
    return value.replace("\\", "\\\\").replace("'", "\\'")


class CloudDatabase:
    """Runs SQL against the supernotedb MariaDB container.

    The MariaDB container receives the OpenBao-rendered environment file as a
    read-only mount, so the password is expanded by the in-container shell
    and never appears in a host process argument.
    """

    def __init__(
        self,
        runtime: str,
        container: str,
        db_user: str,
        database: str,
        environment_file: str,
    ):
        self.runtime = runtime
        self.container = container
        self.db_user = db_user
        self.database = database
        self.environment_file = environment_file

    def _shell(self) -> str:
        return (
            f". {self.environment_file} 2>/dev/null || "
            "{ echo missing-environment-file >&2; exit 96; }; "
            f'MYSQL_PWD="$MYSQL_PASSWORD" exec mariadb -N -B '
            f"-u{self.db_user} {self.database}"
        )

    def sql(self, query: str) -> str:
        result = subprocess.run(
            [
                self.runtime,
                "exec",
                "-i",
                self.container,
                "sh",
                "-c",
                self._shell(),
            ],
            input=query,
            capture_output=True,
            text=True,
        )
        if result.returncode == 96:
            raise RuntimeError(
                f"{self.environment_file} is not readable in the "
                f"{self.container} container"
            )
        if result.returncode != 0:
            raise RuntimeError(
                f"mariadb query failed ({result.returncode}): "
                f"{result.stderr.strip()}"
            )
        return result.stdout

    def find_file_rows(self, file_name: str):
        """Return [(id, md5, size)] for the named non-folder file."""
        output = self.sql(
            "SELECT id, md5, size FROM f_user_file "
            f"WHERE file_name = '{escape_sql(file_name)}' "
            "AND is_folder = 'N' AND is_active = 'Y';"
        )
        rows = []
        for line in output.splitlines():
            if not line.strip():
                continue
            file_id, md5_value, size_value = line.split("\t")
            if md5_value == "NULL":
                md5_value = None
            rows.append((int(file_id), md5_value, int(size_value)))
        return rows

    def update_file(self, file_id: int, md5_value: str, size: int) -> None:
        self.sql(
            f"UPDATE f_user_file SET md5 = '{md5_value}', size = {size} "
            f"WHERE id = {file_id};"
        )


class NullDatabase:
    """Database stand-in for --dry-run."""

    def find_file_rows(self, file_name):  # noqa: D102
        return []

    def update_file(self, file_id, md5_value, size):  # noqa: D102
        raise AssertionError("dry-run must not update the database")


def reconcile(path: str, db, pre_md5, disk_md5, disk_size, update) -> str:
    """Bring the f_user_file row for path in line with the file on disk.

    Returns one of "in-sync", "updated", "unknown-file", or "ambiguous".
    """
    base = os.path.basename(path)
    rows = db.find_file_rows(base)
    same = [
        file_id
        for file_id, md5_value, size_value in rows
        if md5_value == disk_md5 and size_value == disk_size
    ]
    if same:
        return "in-sync"
    # Prefer the row that recorded the content we read before rewriting:
    # that is unambiguous even when the same file name exists twice.
    stale = [
        file_id
        for file_id, md5_value, _size_value in rows
        if md5_value == pre_md5
    ]
    if stale:
        for file_id in stale:
            update(file_id)
        return "updated"
    if len(rows) == 1:
        update(rows[0][0])
        return "updated"
    if not rows:
        # The service has not indexed the file yet; the next run retries.
        return "unknown-file"
    return "ambiguous"


def process_file(path: str, css: str, db, dry_run: bool, log) -> None:
    base = os.path.basename(path)
    pre_md5 = file_md5(path)
    if has_marker(path):
        log(f"already-processed {path}")
    elif dry_run:
        log(f"would-inject {path}")
    else:
        temporary = tempfile.mktemp(
            prefix=base + ".", dir=os.path.dirname(path)
        )
        try:
            injected = inject_css(css)(path, temporary)
            if not injected:
                if os.path.exists(temporary):
                    os.unlink(temporary)
                log(f"already-processed {path}")
                return
            os.chmod(temporary, os.stat(path).st_mode & 0o777)
            os.replace(temporary, path)
            log(f"injected {path}")
        except zipfile.BadZipFile:
            # Still being written by the service; the next run picks it up.
            if os.path.exists(temporary):
                os.unlink(temporary)
            log(f"unready {path}")
            return

    if dry_run:
        return

    disk_md5 = file_md5(path)
    disk_size = os.path.getsize(path)

    def update(file_id: int) -> None:
        db.update_file(file_id, disk_md5, disk_size)

    try:
        outcome = reconcile(
            path, db, pre_md5, disk_md5, disk_size, update
        )
    except RuntimeError as error:
        log(f"warning: could not reconcile sync metadata for {path}: {error}")
        return
    if outcome in ("unknown-file", "ambiguous"):
        log(f"warning: sync metadata {outcome} for {path}")
    else:
        log(f"{outcome} {path}")


def iter_inbox_epubs(data_dir: str):
    for directory, subdirectories, filenames in os.walk(data_dir):
        subdirectories[:] = [
            name for name in subdirectories if not name.startswith(".")
        ]
        if os.path.basename(directory) != "INBOX":
            continue
        for filename in filenames:
            if filename.lower().endswith(".epub"):
                yield os.path.join(directory, filename)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Inject CSS into every EPUB file synced to a Supernote private "
            "cloud INBOX and reconcile its sync metadata."
        )
    )
    parser.add_argument(
        "--data-dir",
        required=True,
        help="The private cloud supernote_data directory on the host.",
    )
    css_group = parser.add_mutually_exclusive_group(required=True)
    css_group.add_argument("--css", help="CSS text to inject.")
    css_group.add_argument(
        "--css-file", help="File containing the CSS text to inject."
    )
    parser.add_argument(
        "--container-runtime",
        default="podman",
        help="OCI runtime binary used to reach the MariaDB container.",
    )
    parser.add_argument(
        "--container",
        default="supernote-mariadb",
        help="MariaDB container name.",
    )
    parser.add_argument(
        "--db-user", default="supernote", help="MariaDB user."
    )
    parser.add_argument(
        "--database", default="supernotedb", help="Database name."
    )
    parser.add_argument(
        "--container-environment-file",
        default="/run/supernote-environment",
        help=(
            "Environment file mounted read-only inside the MariaDB "
            "container, providing MYSQL_PASSWORD."
        ),
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Report what would change without writing anything.",
    )
    arguments = parser.parse_args(argv)

    css = arguments.css
    if css is None:
        with open(arguments.css_file, "r", encoding="utf-8") as handle:
            css = handle.read()

    db = (
        NullDatabase()
        if arguments.dry_run
        else CloudDatabase(
            runtime=arguments.container_runtime,
            container=arguments.container,
            db_user=arguments.db_user,
            database=arguments.database,
            environment_file=arguments.container_environment_file,
        )
    )

    count = 0
    for path in iter_inbox_epubs(arguments.data_dir):
        count += 1
        try:
            process_file(path, css, db, arguments.dry_run, print)
        except FileNotFoundError:
            print(f"warning: vanished mid-run {path}", file=sys.stderr)
    if not count:
        print("no EPUB files found")
    return 0


if __name__ == "__main__":
    sys.exit(main())
