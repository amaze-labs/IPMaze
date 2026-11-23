"""Cross-site request forgery boundary for the cookie session (#412).

The SPA's session is an ambient cookie: a browser attaches it to any request
to this host, whoever started it. `SameSite=Strict` stops most of that, but
"site" is the registrable domain — a sibling origin under the same domain is
same-site — and a deployment can relax the attribute. So every UNSAFE
request to /api that does not authenticate with an `Authorization` header
must PROVE it was started by a page of this origin:

1. **Fetch Metadata first.** Every current browser sends `Sec-Fetch-Site`
   and the page cannot forge it. Only `same-origin` passes — `same-site`
   (a sibling subdomain, another port) and `cross-site` do not, nor
   `none` (a request the user didn't make from a page).
2. **`Origin` otherwise.** A browser without Fetch Metadata still sends
   `Origin` on a cross-origin POST; it must be a trusted origin. `null`
   (sandboxed frames, some redirects) never is.
3. **Neither header:** not a browser making a cross-site request — curl, a
   script, a server-side caller — and it passes.

A trusted origin, for the two checks above, is exact (scheme, host, port,
lower-cased): ``PUBLIC_BASE_URL``'s origin, an explicit
``CORS_ALLOWED_ORIGINS`` entry (the development allowlist: the Vite dev
server), or — for rule 2 only — the request's own origin, which a browser
cannot fake on a cross-site request (it sets `Host` to this server).

A `Bearer ipmz_…` / `Bearer ipmzt_…` header is never ambient (a page can
only send one after a CORS preflight our allowlist answers), so token
callers — scripts, integrations — are not checked. ANY other Authorization
value is: a browser re-sends HTTP `Basic` credentials on its own (IPMaze
behind a proxy with basic auth), and with no token the session falls back
to the cookie. Safe methods are never checked.
"""

from __future__ import annotations

from typing import Iterable, Optional
from urllib.parse import urlsplit

from dependencies import STATIC_TOKEN_PREFIX, TENANT_TOKEN_PREFIX

SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


def normalize_origin(value: Optional[str]) -> Optional[str]:
    """`scheme://host[:port]`, lower-cased, default port dropped; None for
    anything that is not an absolute http(s) origin (incl. `null`)."""
    if not value:
        return None
    try:
        parts = urlsplit(value.strip())
        port = parts.port
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    if parts.path not in ("", "/") or parts.query or parts.fragment or parts.username:
        return None
    host = parts.hostname.lower()
    if ":" in host:  # IPv6 literal
        host = f"[{host}]"
    default = 443 if parts.scheme == "https" else 80
    return f"{parts.scheme}://{host}" + (f":{port}" if port and port != default else "")


def is_token_call(authorization: Optional[str]) -> bool:
    """An `ipmz_` / `ipmzt_` API token in a Bearer header: the one channel a
    browser never attaches by itself."""
    scheme, _, value = (authorization or "").strip().partition(" ")
    value = value.strip()
    return scheme.lower() == "bearer" and value.startswith(
        (STATIC_TOKEN_PREFIX, TENANT_TOKEN_PREFIX)
    )


def trusted_origins(public_base_url: Optional[str], allowlist: Iterable[str]) -> frozenset[str]:
    found = {normalize_origin(public_base_url)} | {normalize_origin(o) for o in allowlist}
    return frozenset(o for o in found if o)


def rejected(
    *,
    method: str,
    path: str,
    headers,
    own_origin: str,
    trusted: frozenset[str],
) -> bool:
    """True when this request must be refused as a possible forgery."""
    if method.upper() in SAFE_METHODS or not path.startswith("/api/"):
        return False
    if is_token_call(headers.get("authorization")):
        return False
    origin = normalize_origin(headers.get("origin"))
    raw_origin = headers.get("origin")
    site = headers.get("sec-fetch-site")
    if site is not None:
        if site.strip().lower() == "same-origin":
            return False
        return origin is None or origin not in trusted
    if raw_origin is None:
        return False
    if origin is None:  # `null` or garbage
        return True
    return origin not in trusted and origin != normalize_origin(own_origin)
