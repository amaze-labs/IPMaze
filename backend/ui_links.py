"""Custom sidebar links (``UI_NAV_LINKS``).

``Label|href[|icon];Label|href`` — a self-hoster's way to put whatever sits
next to IPMaze (Grafana, a wiki, the router's UI, a billing page) into the
sidebar. The SPA renders them as plain links under the inventory nav and
opens external ones in a new tab. ``icon`` is an optional lucide icon name
the SPA knows; anything else falls back to a generic link icon.

Parsed on every request (it is a handful of string ops) so the value can
change without a restart in dev and stays trivially testable.
"""

from __future__ import annotations

import os
import re

MAX_LINKS = 20
MAX_LABEL = 40
_ICON_RE = re.compile(r"^[a-z0-9-]{1,32}$")


def _safe_href(href: str) -> bool:
    # Absolute path on this origin (not protocol-relative) or http(s) URL.
    if href.startswith("/"):
        return not href.startswith("//")
    return href.startswith(("http://", "https://"))


def parse_nav_links(raw: str | None) -> list[dict]:
    if not raw:
        return []
    out: list[dict] = []
    for entry in raw.split(";"):
        parts = [p.strip() for p in entry.split("|")]
        if len(parts) < 2:
            continue
        label, href = parts[0][:MAX_LABEL], parts[1]
        if not label or not _safe_href(href):
            continue
        icon = parts[2] if len(parts) > 2 and _ICON_RE.match(parts[2]) else None
        out.append({"label": label, "href": href, "icon": icon})
        if len(out) >= MAX_LINKS:
            break
    return out


def nav_links_from_env() -> list[dict]:
    return parse_nav_links(os.getenv("UI_NAV_LINKS", ""))
