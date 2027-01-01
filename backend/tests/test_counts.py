"""GET /api/counts (#751): each number is the length of its list, for whoever asks."""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy import event

import token_limits as t
from dependencies import engine
from tests.test_site_routes import acme, demo, erin, keep  # noqa: F401 (fixtures)
from tests.test_token_limits import limited  # noqa: F401 (fixture)

LISTS = ("sites", "networks", "hosts", "appliances", "vips", "clusters", "wifis", "labels", "in_line_devices")


def _counts(client, **kw) -> dict:
    r = client.get("/api/counts", **kw)
    assert r.status_code == 200, r.text
    return r.json()


def _lengths(client, **kw) -> dict:
    """What the sidebar showed when it measured the lists."""
    rows = {name: client.get(f"/api/{name.replace('_', '-')}", **kw).json() for name in LISTS}
    rows["networks"] = [n for n in rows["networks"] if n["kind"] != "mesh"]
    return {name: len(found) for name, found in rows.items()}


def test_nothing_recorded_is_zero(user_client):
    assert _counts(user_client) == dict.fromkeys(LISTS, 0)


def test_each_number_is_its_list(user_client, acme, demo):  # noqa: F811
    there = {"headers": {"X-Tenant-ID": acme}}
    counts = _counts(user_client, **there)
    assert counts == _lengths(user_client, **there) and all(counts.values())
    assert counts["networks"] < len(user_client.get("/api/networks", **there).json())  # the mesh ranges
    assert _counts(user_client) == dict.fromkeys(LISTS, 0)  # personal: another scope


def test_kept_to_some_sites_it_counts_what_they_see(user_client, erin, acme, demo, keep):  # noqa: F811
    everything = _counts(user_client, headers={"X-Tenant-ID": acme})
    seen = []
    for site in demo.values():
        keep(UUID(str(site)))
        counts = _counts(erin)
        assert counts == _lengths(erin) and counts["sites"] == 1
        seen.append(counts)
    assert all(any(c[name] < everything[name] for c in seen) for name in ("networks", "hosts", "appliances", "vips"))
    keep()
    assert _counts(erin) == _lengths(erin)


@pytest.mark.parametrize("area, hidden", [
    *((a, {a}) for a in ("sites", "networks", "hosts", "appliances", "vips", "wifis")),
    ("groups", {"clusters", "labels"}),
])
def test_a_limited_token_needs_what_the_list_needs(limited, area, hidden):  # noqa: F811
    everything = limited.get("/api/counts", None).json()
    others = frozenset(t.AREAS) - {area}
    limits = t.Limits(others, frozenset(prop for prop in t.PROPERTIES if prop.split(".")[0] in others))
    assert limited.get(f"/api/{min(hidden)}", limits).status_code == 403
    assert limited.get("/api/counts", limits).json() == {
        **everything, **dict.fromkeys(hidden), t.WITHHELD: sorted(hidden),
    }


def test_one_statement_counts_them_all(user_client):
    counting = []

    def statement(_conn, _cursor, sql, *_):
        if "count(" in sql.lower():
            counting.append(sql)

    event.listen(engine, "before_cursor_execute", statement)
    try:
        _counts(user_client)
    finally:
        event.remove(engine, "before_cursor_execute", statement)
    assert len(counting) == 1
