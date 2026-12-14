"""Build the downloadable kit from a fixed allowlist, without development state."""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
ARCHIVE = ROOT / "design-system-kit.zip"
FILES = {
    "starter.html": "starter.html",
    "reference.html": "reference.html",
    "navigation.js": "navigation.js",
    "register-data.js": "register-data.js",
    "site-content.js": "site-content.js",
    "KIT.md": "README.md",
    "DESIGN.md": "DESIGN.md",
    ".opencode/skills/design-system/SKILL.md": ".opencode/skills/design-system/SKILL.md",
    "experiments/compositions.css": "foundations/compositions.css",
}
PATTERNS = (
    "components/plate-studio.*",
    "foundations/*.css",
    "foundations/*.js",
    "foundations/industrial.svg",
    "foundations/mark.svg",
    "foundations/motion/*.js",
    "foundations/fonts/*.woff2",
    "foundations/fonts/*-LICENSE.txt",
)


def build():
    # Explicit entries and sorted paths give identical inputs identical archives.
    files = FILES.copy()
    for pattern in PATTERNS:
        for path in ROOT.glob(pattern):
            relative = path.relative_to(ROOT).as_posix()
            files[relative] = relative

    # Fixed archive metadata avoids leaking the host's permissions or timestamps.
    with ZipFile(ARCHIVE, "w") as archive:
        for source, target in sorted(files.items()):
            entry = ZipInfo(target)
            entry.compress_type = ZIP_DEFLATED
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, (ROOT / source).read_bytes())


if __name__ == "__main__":
    build()
