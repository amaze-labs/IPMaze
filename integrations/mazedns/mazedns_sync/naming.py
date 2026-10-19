"""The name rule: an IPMaze hostname / appliance name → one DNS label.

ONE function decides it, so the README, the tests and the reconcile never
disagree. A name that does not survive is skipped by the caller and logged —
never shortened, never guessed. The backend's ssh_config / Ansible files use a
copy (`backend/routers/inventory.py` `dns_label`): keep the two in step.
"""
from __future__ import annotations

import re
import unicodedata
from typing import Optional

LABEL_MAX = 63
FQDN_MAX = 253

_LABEL_RE = re.compile(r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?$")
_INVALID = re.compile(r"[^a-z0-9-]")


def dns_label(name: str) -> Optional[str]:
    """Turn a recorded name into a DNS label, or None when it can't be one.

    - accents are folded (`caffè` → `caffe`), then lowercase;
    - spaces and `_` become `-`;
    - any other character outside `a-z 0-9 -` is dropped;
    - leading / trailing `-` are trimmed.

    A dot is NOT dropped: `srv-01.lab` is already a name in some other
    domain, and gluing it into `srv-01lab` would publish something nobody
    recorded. Such a name, an empty result, or one longer than 63
    characters is None."""
    if not name or "." in name:
        return None
    folded = unicodedata.normalize("NFKD", name)
    folded = "".join(c for c in folded if not unicodedata.combining(c))
    label = folded.strip().lower().replace(" ", "-").replace("_", "-")
    label = _INVALID.sub("", label).strip("-")
    if not label or len(label) > LABEL_MAX or not _LABEL_RE.match(label):
        return None
    return label


def valid_domain(domain: str) -> bool:
    """True for a lowercase DNS domain: dot-separated valid labels, no
    trailing dot, room left for a host label in front of it."""
    if not domain or len(domain) > FQDN_MAX - 2:
        return False
    return all(_LABEL_RE.match(part) and len(part) <= LABEL_MAX
               for part in domain.split("."))


def fqdn(label: str, domain: str) -> Optional[str]:
    """`label.domain`, or None when the whole name would be too long."""
    name = f"{label}.{domain}"
    return name if len(name) <= FQDN_MAX else None


def vip_name(hostname: str, domain: str) -> Optional[str]:
    """A VIP's record name (#236).

    A hostname with a dot is ALREADY a full name — the operator recorded that
    name for that address — and is published as it is, even outside `domain`:
    only lowercased and stripped of a trailing dot, never otherwise rewritten.
    One that isn't a valid DNS name is None. A hostname without a dot follows
    the host rule, `dns_label(hostname).<domain>`."""
    name = (hostname or "").strip()
    if "." not in name:
        label = dns_label(name)
        return fqdn(label, domain) if label else None
    name = name.lower().rstrip(".")
    if len(name) > FQDN_MAX or not all(
        _LABEL_RE.match(part) and len(part) <= LABEL_MAX
        for part in name.split(".")
    ):
        return None
    return name
