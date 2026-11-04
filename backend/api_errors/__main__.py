"""`uv run python -m api_errors export` — regenerate the SPA's English error
catalog from the registry (#332). `tests/test_api_errors.py` fails while the
file on disk differs, so run this after adding or changing a code."""

import json
import sys
from pathlib import Path

from . import export_catalog

CATALOG = Path(__file__).resolve().parents[2] / "frontend" / "src" / "i18n" / "locales" / "en" / "errors.json"


def render() -> str:
    return json.dumps(export_catalog(), indent=2, ensure_ascii=False) + "\n"


if __name__ == "__main__":
    if sys.argv[1:] != ["export"]:
        sys.exit("usage: python -m api_errors export")
    CATALOG.write_text(render(), encoding="utf-8")
    print(f"wrote {CATALOG} ({len(export_catalog())} codes)")
