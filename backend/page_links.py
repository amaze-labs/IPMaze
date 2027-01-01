"""The links to records in a documentation page (#639).

A page is Markdown, and a link to a record is a Markdown link of a scheme of
our own: `[nas-01](ipmaze:host/<id>)`. The id says which record; the text
between the brackets is what its name was, shown only once the record is gone.
A document written by `/api/export` carries no ids, so there the same link
names the record's `_ref`: `[nas-01](ipmaze:host/h_3)`.

Nothing else is stored about a link: who a page mentions is read off its text.
"""

from __future__ import annotations

import re
from typing import Callable, Mapping, Optional
from uuid import UUID

# What a link can point at. Closed: the web app has a page for each. The twin
# is `PAGE_LINK_KINDS` in `frontend/src/lib/pageLinks.ts`.
PAGE_LINK_KINDS = ("site", "network", "host", "appliance", "vip", "cluster", "wifi", "page", "in-line-device")

# In place of an id: the record was gone when the page was exported.
DELETED = "deleted"

# Wherever it stands: Markdown has more than one way to write a link, and an
# id has to become a ref in all of them.
_LINK = re.compile(r"\bipmaze:(" + "|".join(PAGE_LINK_KINDS) + r")/([\w-]*)")
_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")


def _replace(body: str, target: Callable[[str, str], str]) -> str:
    return _LINK.sub(lambda m: f"ipmaze:{m[1]}/{target(m[1], m[2])}", body)


def bad_link(body: str) -> Optional[str]:
    """The first link whose target is neither an id nor `deleted`."""
    for m in _LINK.finditer(body):
        if m[2] != DELETED and not _ID.fullmatch(m[2]):
            return m[0]
    return None


def to_refs(body: str, refs: Mapping[str, Mapping[UUID, str]]) -> str:
    """The body as an export writes it: ids become refs, and what points at
    nothing in the workspace is `deleted`, so no id leaves with it."""
    def ref(kind: str, target: str) -> str:
        return refs[kind].get(UUID(target), DELETED) if _ID.fullmatch(target) else DELETED
    return _replace(body, ref)


def to_ids(body: str, ids: Mapping[str, Mapping[str, UUID]], unknown: Callable[[str], None]) -> str:
    """The way back. A ref the document doesn't have is told to `unknown`, and
    the link reads as one to a deleted record."""
    def target(kind: str, ref: str) -> str:
        found = ids[kind].get(ref)
        if found is not None:
            return str(found)
        if ref != DELETED:
            unknown(f"ipmaze:{kind}/{ref}")
        return DELETED
    return _replace(body, target)
