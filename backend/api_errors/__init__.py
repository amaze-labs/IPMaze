"""Stable error codes for the API (#332).

Every error the API raises on purpose comes from ONE registry: a code maps to
its HTTP status and its English template. The response is

    {"detail": "<the template, filled>", "code": "<code>", "params": {...}}

`detail` is exactly the English sentence clients have always read; `code` is
a closed, snake_case set that is never renamed once released; `params` holds
the values the sentence interpolates, so the SPA can say the same thing in
the user's language (`frontend/src/i18n/locales/en/errors.json` is generated
from this registry: `uv run python -m api_errors export`).

The registry is split by area (one module per area, each an `ERRORS` dict) so
the files never collide; a code defined twice fails at import.

    raise api_error("site_not_found")
    raise api_error("ip_in_use", ip=ip, owner=label)
    raise invalid("mac_invalid")          # inside a pydantic validator

Nothing outside this package constructs an `HTTPException` (a test scans for
it): a new error is a new registry entry.
"""

from __future__ import annotations

import string
from typing import Any, Mapping, Optional
from uuid import UUID

from fastapi import HTTPException
from pydantic_core import PydanticCustomError

from . import (
    appliances,
    auth,
    core,
    hosts,
    in_line,
    networks,
    overlays,
    pages,
    public_addresses,
    pydantic_builtins,
    scans,
    sites,
    tenants,
    token_limits,
    transfer,
    validation,
    wifis,
)

# code -> (status, English template). status None = never raised by us: a
# pydantic built-in type kept here only so the SPA can translate it.
REGISTRY: dict[str, tuple[Optional[int], str]] = {}
for _module in (core, auth, tenants, transfer, networks, sites, hosts, appliances, overlays, validation, wifis, public_addresses, pages, in_line, token_limits, scans, pydantic_builtins):
    for _code, _entry in _module.ERRORS.items():
        if _code in REGISTRY:
            raise RuntimeError(f"api_errors: code {_code!r} defined twice ({_module.__name__})")
        REGISTRY[_code] = _entry


def template_fields(template: str) -> set[str]:
    return {f for _, f, _, _ in string.Formatter().parse(template) if f}


# How much of one text an error repeats. No sentence or value of ours is half
# as long; what a request sent can be megabytes, and an error names it in its
# `detail`, its `params` and its label.
TEXT_MAX = 1000


def cut(text: str, limit: int = TEXT_MAX) -> str:
    """`text`, or its start and "…" when it is longer than `limit`."""
    return text if len(text) <= limit else text[:limit] + "…"


def _jsonable(v: Any) -> Any:
    if isinstance(v, str):
        return cut(v)
    if isinstance(v, (int, float, bool)) or v is None:
        return v
    if isinstance(v, UUID):
        return str(v)
    if isinstance(v, Mapping):
        return {str(k): _jsonable(x) for k, x in v.items()}
    if isinstance(v, (list, tuple, set, frozenset)):
        return [_jsonable(x) for x in v]
    return str(v)


class ApiError(HTTPException):
    """An HTTPException that also carries its registry code and params.
    `main.py` answers it as {detail, code, params}, headers kept."""

    def __init__(
        self,
        code: str,
        status_code: int,
        detail: Any,
        params: dict[str, Any],
        headers: Optional[dict[str, str]] = None,
    ):
        super().__init__(status_code=status_code, detail=detail, headers=headers)
        self.code = code
        self.params = params


def api_error(
    code: str,
    *,
    headers: Optional[dict[str, str]] = None,
    detail: Any = None,
    status_code: Optional[int] = None,
    **params: Any,
) -> ApiError:
    """The exception for `code`, its message rendered from the registry.
    `detail` overrides the body's detail (only for the few responses whose
    detail is not a sentence, e.g. the password policy's list);
    `status_code` only for a code shared by statuses on purpose."""
    status, template = REGISTRY[code]
    if status is None and status_code is None:
        raise RuntimeError(f"api_errors: {code!r} is a pydantic built-in, not raised by the API")
    # Cut before the sentence is made: a copy of a long value is as long.
    params = {k: cut(v) if isinstance(v, str) else v for k, v in params.items()}
    message = template.format(**params) if detail is None else detail
    return ApiError(code, status_code or status, message, _jsonable(params), headers)


def invalid(code: str, **params: Any) -> PydanticCustomError:
    """For a pydantic validator: a ValueError (PydanticCustomError IS one,
    so `except ValueError` keeps catching it) whose 422 entry carries `code`
    as its `type` and `params` as its `ctx`, with the same English text."""
    _, template = REGISTRY[code]
    return PydanticCustomError(code, template, _jsonable(params) or None)


def from_value_error(exc: ValueError, code: str = "invalid_value") -> ApiError:
    """A router that catches a validator's ValueError and answers 422 with
    its text: keeps the validator's own code when it has one, else the
    pass-through `invalid_value` (the text as is, no translation)."""
    if isinstance(exc, PydanticCustomError):
        return api_error(exc.type, status_code=REGISTRY[exc.type][0] or 422, **(exc.context or {}))
    return api_error(code, message=str(exc))


def export_catalog() -> dict[str, str]:
    """The English catalog the SPA translates from: `{x}` -> `{{x}}`."""
    out = {}
    for code, (_, template) in sorted(REGISTRY.items()):
        parts = []
        for literal, field, _, _ in string.Formatter().parse(template):
            parts.append(literal)
            if field:
                parts.append("{{" + field + "}}")
        out[code] = "".join(parts)
    return out
