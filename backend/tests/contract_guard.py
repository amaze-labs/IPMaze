"""Pytest plugin (#419): every status the test suite sees an operation
answer must be declared for that operation in `/openapi.json`.

Every `TestClient` request is recorded as (method, path, status); at the end
of the session each one is matched to its route and checked against the
document `openapi_contract` builds. An undeclared status fails the run and is
listed — fix the rule in `openapi_contract.statuses`, not the test. Requests
to no route (a 404 / 405 / 307 the router answers by itself) and to routes
outside the schema are not operations and are skipped.

In several processes (`pytest -n`, #673) each worker checks what it saw and
sends the problems to the main process, which fails the run: the exit status
a worker sets is not the run's.
"""

from __future__ import annotations

from collections import defaultdict

import pytest

_seen: dict[tuple[str, str], set[int]] = defaultdict(set)
_apps: list = []
_from_workers: set[str] = set()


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


@pytest.hookimpl(optionalhook=True)
def pytest_testnodedown(node, error):
    """pytest-xdist, in the main process: a worker is done."""
    _from_workers.update(getattr(node, "workeroutput", {}).get("undeclared", []))


def pytest_sessionfinish(session, exitstatus):
    if exitstatus != 0:
        return
    problems = set(undeclared(_apps[0], _seen)) if _apps else set()
    if hasattr(session.config, "workeroutput"):
        session.config.workeroutput["undeclared"] = sorted(problems)
        return
    problems |= _from_workers
    if problems:
        reporter = session.config.pluginmanager.get_plugin("terminalreporter")
        lines = ["", "Statuses answered but not declared in /openapi.json (#419):"]
        lines += [f"  {p}" for p in sorted(problems)]
        lines += ["Declare them in openapi_contract.statuses."]
        if reporter is not None:
            reporter.write_line("\n".join(lines), red=True)
        session.exitstatus = 1
