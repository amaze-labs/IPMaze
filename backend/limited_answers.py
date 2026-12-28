"""Applies a token's limits (#688) to a request: whether it may be made, when
the token is resolved, and what is left of the answer, on its way out. What
may be seen is in `token_limits.py`."""
from __future__ import annotations

import json
from itertools import groupby
from typing import Any, Optional

from fastapi import Request
from starlette.concurrency import run_in_threadpool

from api_errors import api_error
from token_limits import ROUTES, Limits, apply_limits, check_route, read_limits

STATE_KEY = "token_limits"


def limit_request(request: Request, stored: Any) -> Optional[Limits]:
    """The limits of the token that makes this request, None for a token
    without any. 403 for a call it can't make. From here on the answer goes
    through `LimitedAnswerMiddleware`."""
    limits = read_limits(stored)
    if limits is None:
        return None
    setattr(request.state, STATE_KEY, limits)
    if request.method != "GET":
        raise api_error("read_only_token")
    route = request.scope.get("route")
    check_route(getattr(route, "path_format", None), request.query_params.keys(), limits)
    return limits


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


def limited_body(path: Optional[str], status: int, body: bytes, limits: Limits) -> bytes:
    if status >= 400:
        return _limited_error(body)
    route = ROUTES[path or ""]
    if path == "/api/metrics":
        return _sorted_samples(body)
    if route.shape is None:  # text: the route wrote only what the token reads
        return body
    return _dump(apply_limits(path, json.loads(body), limits))


class LimitedAnswerMiddleware:
    """Holds the whole answer to a limited token and sends what is left of it.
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
            if STATE_KEY not in state:
                await send(message)
                return
            if message["type"] == "http.response.start":
                start.update(message)
                return
            if message["type"] != "http.response.body":
                raise RuntimeError(f"{message['type']} in the answer to a limited token")
            body.extend(message.get("body", b""))
            if message.get("more_body"):
                return
            path = getattr(scope.get("route"), "path_format", None)
            left = await run_in_threadpool(limited_body, path, start["status"], bytes(body), state[STATE_KEY])
            headers = [(k, v) for k, v in start["headers"] if k.lower() != b"content-length"]
            await send({**start, "headers": [*headers, (b"content-length", str(len(left)).encode())]})
            await send({"type": "http.response.body", "body": left})

        await self.app(scope, receive, hold)
