"""The OpenAPI document as the API really behaves (#419).

FastAPI writes `/openapi.json` from the routes' signatures, which say nothing
about IPMaze's own errors (`{detail, code, params}`, `api_errors/`), the
statuses its dependencies and middlewares answer, or how a caller
authenticates. A schema-driven tool (Schemathesis, a generated client) then
reads every 401 / 403 / 404 / 409 as a contract violation. This module adds,
documentation only — no response changes:

- `ApiError`, the one error body, and the 422 as either it or FastAPI's
  request-validation list;
- the three ways in (`securitySchemes`), per operation from its
  dependencies: `get_context` takes the cookie session, a personal `ipmz_`
  token or a workspace `ipmzt_` token; `verify_jwt` the first two; no
  dependency = public;
- the error statuses an operation can answer, derived from what it is —
  every one of them observed by the test suite, which fails on a status an
  operation answers without declaring it (`tests/conftest.py`).
"""

from __future__ import annotations

import re
from typing import Any, Callable

from fastapi import FastAPI
from fastapi.routing import APIRoute

import openapi_examples
from dependencies import ACCESS_TOKEN_COOKIE

UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}


def datetime_query(description: str):
    """A `datetime` query parameter documented as what it accepts (#419):
    an ISO 8601 date-time — or a Unix timestamp in seconds, which pydantic
    has always taken too and scripts may send. Documented, not narrowed."""
    from fastapi import Query

    return Query(
        default=None,
        description=f"{description} ISO 8601 date-time (`2026-01-31T12:00:00Z`) or Unix seconds.",
        json_schema_extra={
            "anyOf": [
                {"type": "string", "format": "date-time"},
                # Seconds, or milliseconds past ±2e10: years 1 to 9999.
                {"type": "number", "minimum": -62135596800000, "exclusiveMaximum": 253402300800000},
            ]
        },
    )

API_ERROR = {
    "title": "ApiError",
    "type": "object",
    "description": (
        "Every error IPMaze raises on purpose. Branch on `code`: a snake_case "
        "closed set, never renamed. `detail` is the English sentence, "
        "`params` the values it names."
    ),
    "properties": {
        "detail": {
            "title": "Detail",
            "description": (
                "The English sentence — or, for `password_policy` only, "
                "`{message, errors}` with one line per broken rule."
            ),
            "anyOf": [
                {"type": "string"},
                {
                    "type": "object",
                    "properties": {
                        "message": {"type": "string"},
                        "errors": {"type": "array", "items": {"type": "string"}},
                    },
                },
            ],
        },
        "code": {"type": "string", "title": "Code"},
        "params": {"type": "object", "title": "Params", "additionalProperties": True},
    },
    "required": ["detail", "code", "params"],
}

SECURITY_SCHEMES = {
    "cookieSession": {
        "type": "apiKey",
        "in": "cookie",
        # `__Host-ipmaze_session` over HTTPS, `ipmaze_session` over http (#417).
        "name": ACCESS_TOKEN_COOKIE,
        "description": "The web app's session (sign in with POST /api/login).",
    },
    "apiToken": {
        "type": "http",
        "scheme": "bearer",
        "description": (
            "A person's API token, `ipmz_…`. Personal workspace by default; "
            "`X-Tenant-ID` reaches a shared one. Scope `read` answers 403 to "
            "anything but a read."
        ),
    },
    "tenantToken": {
        "type": "http",
        "scheme": "bearer",
        "description": "A shared workspace's service token, `ipmzt_…`, always in its own workspace.",
    },
}

_RETRY_AFTER = {
    "Retry-After": {
        "description": "Seconds to wait before trying again.",
        "schema": {"type": "integer"},
    }
}

# Status → (description, extra response fields). Every one is an ApiError,
# except 422 (see `_error_response`).
_ERRORS: dict[int, str] = {
    400: "A request the API refuses as it is (a bad `X-Tenant-ID`, a weak password, an invalid link).",
    401: "Not signed in, or the session / token is invalid or revoked.",
    403: (
        "Not allowed: the role, a read-only token, a browser-only route, a "
        "workspace that requires two-factor, or a cross-site request."
    ),
    404: "Not found in this workspace (or the feature is off).",
    408: "The request body took too long to arrive.",
    409: "A conflict: the name or address is taken, the record is in use.",
    413: "The request body is too large.",
    415: "The request body is not JSON.",
    422: "A value breaks a rule: FastAPI's validation list, or an ApiError.",
    429: "Too many requests.",
    500: "Internal error (nothing about it is in the body).",
    503: (
        "The database is busy with another write (SQLite); retry after `Retry-After` "
        "seconds. Or the two-factor secret can't be read (`mfa_secret_unreadable`)."
    ),
}


def _calls(route: APIRoute) -> set[Callable[..., Any]]:
    """Every dependency the route resolves, recursively."""
    found: set[Callable[..., Any]] = set()
    stack = [route.dependant]
    while stack:
        dep = stack.pop()
        if dep.call is not None:
            found.add(dep.call)
        stack.extend(dep.dependencies)
    return found


def _error_response(status: int) -> dict:
    ref = {"$ref": "#/components/schemas/ApiError"}
    if status == 422:
        schema: dict = {"oneOf": [{"$ref": "#/components/schemas/HTTPValidationError"}, ref]}
    else:
        schema = ref
    response: dict = {"description": _ERRORS[status], "content": {"application/json": {"schema": schema}}}
    if status in (429, 503):
        response["headers"] = _RETRY_AFTER
    return response


def statuses(*, method: str, auth: str, has_params: bool) -> set[int]:
    """The error statuses an operation declares — what it is decides them.

    `auth` is "context" (get_context), "user" (verify_jwt) or "public"."""
    unsafe = method in UNSAFE
    found = {500, 503}
    if auth != "public":
        found |= {401, 403, 429}           # bad credential (throttled), role / scope
    if auth == "context":
        found.add(400)                     # a malformed X-Tenant-ID
    if unsafe:
        # Cross-site refusal (403), every domain rule of a write (400 / 404 /
        # 409 / 422), the body ceiling (413), the sign-in limiters (429).
        found |= {400, 401, 403, 404, 409, 413, 422, 429}
    if has_params:
        found |= {404, 422}                # a path id, a query value
    return found


def enrich(app: FastAPI, schema: dict) -> dict:
    """Add the errors, the security schemes and each operation's statuses
    to the document FastAPI generated."""
    components = schema.setdefault("components", {})
    schemas = components.setdefault("schemas", {})
    schemas["ApiError"] = API_ERROR
    schemas.setdefault("HTTPValidationError", {
        "title": "HTTPValidationError",
        "type": "object",
        "properties": {"detail": {"type": "array", "items": {"$ref": "#/components/schemas/ValidationError"}}},
    })
    components["securitySchemes"] = SECURITY_SCHEMES

    from dependencies import get_context, verify_jwt, verify_jwt_suspended_too

    for route in app.routes:
        if not isinstance(route, APIRoute) or not route.include_in_schema:
            continue
        calls = _calls(route)
        auth = "context" if get_context in calls else "user" if calls & {verify_jwt, verify_jwt_suspended_too} else "public"
        has_params = bool(
            route.dependant.path_params
            or route.dependant.query_params
            or route.dependant.body_params
        )
        for method in route.methods:
            op = schema["paths"].get(route.path_format, {}).get(method.lower())
            if op is None:
                continue
            if auth == "context":
                op["security"] = [{"cookieSession": []}, {"apiToken": []}, {"tenantToken": []}]
            elif auth == "user":
                op["security"] = [{"cookieSession": []}, {"apiToken": []}]
            else:
                op["security"] = []
            responses = op.setdefault("responses", {})
            # A status the route declares itself (`responses=` on the
            # decorator) keeps its description and gets the ApiError body.
            declared = {
                int(key): response.get("description")
                for key, response in route.responses.items()
                if str(key).isdigit() and int(key) in _ERRORS
            }
            found = statuses(method=method, auth=auth, has_params=has_params)
            for status in sorted(found | declared.keys()):
                response = _error_response(status)
                response["description"] = declared.get(status) or response["description"]
                responses[str(status)] = response
    _no_null_parameters(schema)
    add_links(schema)
    openapi_examples.apply(schema)
    return schema


def _no_null_parameters(schema: dict) -> None:
    """A header, query or path parameter is absent or a string, never null:
    `Optional[...]` makes FastAPI offer a `null` branch, which a client then
    sends as the text `null` (an `X-Tenant-ID: null` is a 400). Absence is
    what `required: false` already says."""
    for item in schema["paths"].values():
        for op in item.values():
            for param in op.get("parameters", []):
                branches = param.get("schema", {}).get("anyOf")
                if not branches:
                    continue
                kept = [b for b in branches if b != {"type": "null"}]
                if len(kept) == 1:
                    param["schema"].pop("anyOf")
                    param["schema"].update(kept[0])
                else:
                    param["schema"]["anyOf"] = kept


def _resolve(schema: dict, node: dict) -> dict:
    ref = node.get("$ref")
    return schema["components"]["schemas"][ref.rsplit("/", 1)[-1]] if ref else node


def add_links(schema: dict) -> None:
    """From each create to what works on the record it made (#421): a 201
    whose body has an `id` links to every operation under `<its path>/{x}`,
    with `x` = that id and the create's own path parameters passed on —
    `POST /api/overlays/{overlay_id}/members` to `…/members/{member_id}`,
    `POST /api/sites` to `/api/sites/{site_id}/speedtests` too. A stateful
    tool follows them to reach the id routes with ids that exist."""
    paths = schema["paths"]
    for path, item in paths.items():
        create = item.get("post")
        created = (create or {}).get("responses", {}).get("201")
        if not created:
            continue
        body = created.get("content", {}).get("application/json", {}).get("schema", {})
        if "id" not in _resolve(schema, body).get("properties", {}):
            continue
        own = set(re.findall(r"\{(\w+)\}", path))
        links = {}
        for target, target_item in paths.items():
            m = re.match(re.escape(path) + r"/\{(\w+)\}(/|$)", target)
            # Only where every path parameter is known: not a port of the
            # appliance just created, which needs a port id too.
            if not m or set(re.findall(r"\{(\w+)\}", target)) != own | {m.group(1)}:
                continue
            for method, op in target_item.items():
                params = {name: f"$request.path.{name}" for name in own}
                params[m.group(1)] = "$response.body#/id"
                links[op["operationId"]] = {
                    "operationId": op["operationId"],
                    "parameters": params,
                    "description": f"`{method.upper()} {target}` on the record just created.",
                }
        if links:
            created["links"] = links


def install(app: FastAPI) -> None:
    """Serve FastAPI's own document, enriched, as `/openapi.json` — built
    once, with every argument FastAPI itself passes (`FastAPI.openapi`)."""

    def openapi() -> dict:
        if app.openapi_schema is None:
            enrich(app, FastAPI.openapi(app))
        return app.openapi_schema

    app.openapi = openapi  # type: ignore[method-assign]
