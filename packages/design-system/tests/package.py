"""Check the installed trees, without a browser or network in the Nix sandbox."""

import re
import sys
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZipFile

REFERENCES = {
    ".html": re.compile(r'\b(?:src|href)="([^"]+)"'),
    ".css": re.compile(r"""url\(["']?([^"')]+)"""),
    ".js": re.compile(r"""^import\s+(?:[^;]*?\s+from\s+)?["']([^"']+)""", re.M),
}


def test_assets(root):
    # Resolve relative imports, font URLs and page links at their installed paths.
    for source in root.rglob("*"):
        pattern = REFERENCES.get(source.suffix)
        if not pattern:
            continue
        for ref in pattern.findall(source.read_text()):
            url = urlsplit(ref)
            if url.scheme or not url.path:
                continue
            target = (source.parent / url.path).resolve()
            assert target.is_relative_to(root) and target.is_file(), (source, ref)


def test_distribution(kit, manual):
    # The manual download must match the dependency byte for byte.
    with ZipFile(manual / "design-system-kit.zip") as archive:
        installed = {p.relative_to(kit).as_posix() for p in kit.rglob("*") if p.is_file()}
        assert installed == set(archive.namelist())
        for name in installed:
            assert (kit / name).read_bytes() == archive.read(name), name

    # Check public entry points that are not all referenced by the starter.
    for name in (
        "foundations/base.css",
        "foundations/catalog.js",
        "foundations/industrial.svg",
        "components/plate-studio.js",
        ".opencode/skills/design-system/SKILL.md",
        "DESIGN.md",
    ):
        assert (kit / name).is_file(), name
    assert (manual / "index.html").is_file()
    assert not (kit / "index.html").exists()
    for tree in (kit, manual):
        test_assets(tree)


if __name__ == "__main__":
    test_distribution(*map(Path, sys.argv[1:]))
