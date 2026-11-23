"""Pytest plugin (#419): every status the test suite sees an operation
answer must be declared for that operation in `/openapi.json`.

Every `TestClient` request is recorded as (method, path, status); at the end
of the session each one is matched to its route and checked against the
document `openapi_contract` builds. An undeclared status fails the run and is
listed — fix the rule in `openapi_contract.statuses`, not the test. Requests
to no route (a 404 / 405 / 307 the router answers by itself) and to routes
outside the schema are not operations and are skipped.
"""

from __future__ import annotations

from collections import defaultdict

_seen: dict[tuple[str, str], set[int]] = defaultdict(set)
_apps: list = []


def pytest_configure(config):
    from starlette.testclient import TestClient

    original = TestClient.request

    def request(self, method, url, *args, **kwargs):
        response = original(self, method, url, *args, **kwargs)
        _seen[(method.upper(), response.request.url.path)].add(response.status_code)
        if not _apps:
            _apps.append(self.app)
        return response

    TestClient.request = request


def undeclared(app, seen) -> list[str]:
    from fastapi.routing import APIRoute
    from starlette.routing import Match

    schema = app.openapi()
    problems = []
    for (method, path), codes in sorted(seen.items()):
        scope = {"type": "http", "path": path, "method": method, "root_path": ""}
        route = next(
            (r for r in app.router.routes if r.matches(scope)[0] == Match.FULL), None
        )
        if not isinstance(route, APIRoute) or not route.include_in_schema:
            continue
        op = schema["paths"].get(route.path_format, {}).get(method.lower(), {})
        declared = {int(s) for s in op.get("responses", {})}
        for code in sorted(codes - declared):
            problems.append(f"{method} {route.path_format} answered {code}")
    return sorted(set(problems))


def pytest_sessionfinish(session, exitstatus):
    if not _apps or exitstatus != 0:
        return
    problems = undeclared(_apps[0], _seen)
    if problems:
        reporter = session.config.pluginmanager.get_plugin("terminalreporter")
        lines = ["", "Statuses answered but not declared in /openapi.json (#419):"]
        lines += [f"  {p}" for p in problems]
        lines += ["Declare them in openapi_contract.statuses."]
        if reporter is not None:
            reporter.write_line("\n".join(lines), red=True)
        session.exitstatus = 1
