"""Check installed assets without a browser or network in the Nix sandbox."""

import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

REFERENCES = {
    ".css": re.compile(r"""url\(["']?([^"')]+)"""),
    ".js": re.compile(r"""^import\s+(?:[^;]*?\s+from\s+)?["']([^"']+)""", re.M),
}


def test_assets(root):
    # Resolve relative imports and font URLs at their installed paths.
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


def test_distribution(kit):
    # Only expose reusable assets, with the three Plotter families and licences.
    assert not list(kit.rglob("*.html"))
    assert not list(kit.rglob("*.zip"))
    fonts = kit / "foundations/fonts"
    families = {"archivo", "ibm-plex-sans", "inconsolata"}
    assert {p.name.split("-latin-")[0] for p in fonts.glob("*.woff2")} == families
    for family in families:
        assert (fonts / f"{family}-LICENSE.txt").is_file()

    for name in (
        "foundations/base.css",
        "foundations/roles.css",
        "foundations/industrial.svg",
        "components/plate-studio.js",
        ".opencode/skills/design-system/SKILL.md",
        "DESIGN.md",
    ):
        assert (kit / name).is_file(), name
    test_assets(kit)


if __name__ == "__main__":
    test_distribution(Path(sys.argv[1]).resolve())
