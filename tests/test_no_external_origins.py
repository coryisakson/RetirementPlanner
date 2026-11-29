"""The frontend must not reference any external origin (no CDN fonts, scripts or APIs)."""

import re
from pathlib import Path

WEB = Path(__file__).resolve().parents[1] / "web"
URL = re.compile(r"""(?:https?:)?//[a-z0-9.-]+\.[a-z]{2,}""", re.IGNORECASE)


def _frontend_files() -> list[Path]:
    files = [WEB / "index.html", *(WEB / "src").rglob("*")]
    dist = WEB / "dist"
    if dist.is_dir():
        files += [p for p in dist.rglob("*") if p.suffix in {".html", ".css"}]
    return [p for p in files if p.is_file()]


def test_frontend_has_no_external_urls() -> None:
    files = _frontend_files()
    assert files
    for path in files:
        hits = URL.findall(path.read_text(errors="ignore"))
        assert not hits, f"{path} references external origin(s): {hits}"
