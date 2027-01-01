"""Applies a token's limits (#688) to a request: whether it may be made, when
the token is resolved, and what is left of the answer, on its way out. What
may be seen is in `token_limits.py`, what may be changed in `token_writes.py`.
The answer to somebody kept to some sites (#742) goes the same way out."""
from __future__ import annotations

import json
from itertools import groupby
from typing import Any, Optional

from fastapi import Request
from sqlmodel import Session
from starlette.concurrency import run_in_threadpool

import site_answers
from api_errors import api_error
from token_limits import ROUTES, Limits, apply_limits, check_route, read_limits
from token_writes import check_drops, check_public, check_write, write_answer

STATE_KEY = "token_limits"


def limit_request(request: Request, stored: Any) -> Optional[Limits]:
    """The limits of the token that makes this request, None for a token
    without any. 403 for a call it can't make. From here on the answer goes
    through `LimitedAnswerMiddleware`."""
    limits = read_limits(stored)
    if limits is None:
        return None
    setattr(request.state, STATE_KEY, limits)
    path = getattr(request.scope.get("route"), "path_format", None)
    if request.method == "GET":
        check_route(path, request.query_params.keys(), limits)
    elif not limits.writes:
        raise api_error("read_only_token")
    else:
        check_write(
            request.method, path, request.query_params.keys(), request.path_params, _sent_body(request), limits,
        )
    return limits


def limit_context(request: Request, session: Session, ctx: Any) -> None:
    """The rest of `limit_request`, once the scope is known."""
    if ctx.limits is not None and request.method != "GET":
        path = request.scope["route"].path_format
        check_public(session, ctx, request.method, path, request.path_params, _sent_body(request))
        check_drops(session, ctx, request.method, path, request.path_params, _sent_body(request), request.query_params)


def _sent_body(request: Request) -> Any:
    """What the route is about to validate: FastAPI has read the body, when
    the route takes one, before it resolves the caller."""
    try:
        return json.loads(getattr(request, "_body", b"") or b"null")
    except ValueError:  # not JSON: a 422 from the route
        return None


def _limited_error(body: bytes) -> bytes:
    """An error may name a record ("the network 10.20.0.0/24 is full"): only
    its code is left. A sentence without parameters is the same for everybody,
    and a validation error repeats the request."""
    try:
        error = json.loads(body)
    except ValueError:
        return body
    if not isinstance(error, dict) or not error.get("params") or str(error.get("code")).startswith("limited_token_"):
        return body
    return _dump({"detail": error["code"], "code": error["code"], "params": {}})


def _dump(answer: Any) -> bytes:
    return json.dumps(answer, ensure_ascii=False, separators=(",", ":")).encode()


def _sorted_samples(body: bytes) -> bytes:
    """The samples of each metric by their labels: the database's order can
    follow an index on a name."""
    out: list[bytes] = []
    for heading, lines in groupby(body.splitlines(keepends=True), key=lambda line: line.startswith(b"#")):
        out.extend(lines if heading else sorted(lines))
    return b"".join(out)


def limited_body(method: str, path: Optional[str], status: int, body: bytes, limits: Limits) -> bytes:
    if status >= 400:
        return _limited_error(body)
    if status == 204:
        return body
    if method != "GET":
        return _dump(write_answer(method, path or "", json.loads(body), limits))
    route = ROUTES[path or ""]
    if path == "/api/metrics":
        return _sorted_samples(body)
    if route.shape is None:  # text: the route wrote only what the token reads
        return body
    return _dump(apply_limits(path, json.loads(body), limits))


def _left(scope: dict, status: int, headers: list, body: bytes) -> bytes:
    """The sites first, then the token's limits: these know nothing of sites."""
    state = scope["state"]
    if site_answers.STATE_KEY in state:
        kind = next((v.decode("latin-1") for k, v in headers if k.lower() == b"content-type"), "")
        body = site_answers.site_answer(status, kind, body, state[site_answers.STATE_KEY])
    if STATE_KEY in state:
        path = getattr(scope.get("route"), "path_format", None)
        body = limited_body(scope["method"], path, status, body, state[STATE_KEY])
    return body


class LimitedAnswerMiddleware:
    """Holds the whole answer to a limited caller and sends what is left of it.
    The innermost middleware, so nothing outside ever has the rest. An answer
    it can't rewrite is a 500, never sent as it is."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        state = scope.setdefault("state", {})
        start: dict = {}
        body = bytearray()

        async def hold(message):
            if STATE_KEY not in state and site_answers.STATE_KEY not in state:
                await send(message)
                return
            if message["type"] == "http.response.start":
                start.update(message)
                return
            if message["type"] != "http.response.body":
                raise RuntimeError(f"{message['type']} in the answer to a limited caller")
            body.extend(message.get("body", b""))
            if message.get("more_body"):
                return
            left = await run_in_threadpool(_left, scope, start["status"], start["headers"], bytes(body))
            headers = [(k, v) for k, v in start["headers"] if k.lower() != b"content-length"]
            if start["status"] != 204:  # which has no body, and so no length
                headers.append((b"content-length", str(len(left)).encode()))
            await send({**start, "headers": headers})
            await send({"type": "http.response.body", "body": left})

        await self.app(scope, receive, hold)
