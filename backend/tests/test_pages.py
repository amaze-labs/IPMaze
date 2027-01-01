"""Documentation pages (#639): what a page keeps, who may write one, two
saves at once, and links that survive an export."""

from __future__ import annotations

from uuid import uuid4

import pytest

from tests.conftest import delete_account, join, login, register

GONE = "00000000-0000-4000-8000-000000000000"


def _page(client, title="Home lab", body="", status=201):
    r = client.post("/api/pages", json={"title": title, "body": body})
    assert r.status_code == status, r.text
    return r.json()


def _put(client, page, status=200, **body):
    r = client.put(f"/api/pages/{page['id']}", json={"revision": page["revision"], **body})
    assert r.status_code == status, r.text
    return r.json()


def _code(answer: dict) -> str:
    return answer.get("code") or answer["detail"][0]["type"]


# ---- the page itself ---------------------------------------------------------


def test_a_page_is_kept_as_written(user_client):
    page = _page(user_client, "  Home lab ", "# One\r\n\r\ntwo\n")
    assert (page["title"], page["body"], page["revision"]) == ("Home lab", "# One\n\ntwo\n", 1)
    assert page["updated_by"] == user_client.get("/api/users/me").json()["username"]
    assert user_client.get(f"/api/pages/{page['id']}").json() == page
    assert user_client.get("/api/pages").json() == [page]


def test_pages_are_listed_by_title_whatever_the_case(user_client):
    for title in ("beta", "Alpha", "gamma"):
        _page(user_client, title)
    assert [p["title"] for p in user_client.get("/api/pages").json()] == ["Alpha", "beta", "gamma"]


@pytest.mark.parametrize("body, code", [
    ({"title": "   "}, "page_title_required"),
    ({"title": "x" * 121}, "string_too_long"),
    ({"title": "x", "body": "x" * 100_001}, "string_too_long"),
    ({"title": "x", "body": "a\u0000b"}, "value_not_storable"),
    ({"title": "x", "body": "[nas](ipmaze:host/nas-01)"}, "page_link_invalid"),
    ({"title": "x", "body": "[nas](ipmaze:host/)"}, "page_link_invalid"),
])
def test_what_a_page_refuses(user_client, body, code):
    r = user_client.post("/api/pages", json=body)
    assert (r.status_code, _code(r.json())) == (422, code)


def test_the_text_of_a_workspace_is_bounded(user_client, monkeypatch):
    import routers.pages as pages

    monkeypatch.setattr(pages, "PAGES_TOTAL_MAX", 10)
    page = _page(user_client, body="x" * 6)
    assert _page(user_client, body="x" * 5, status=409)["code"] == "pages_full"
    assert _put(user_client, page, 409, body="x" * 11)["code"] == "pages_full"
    page = _put(user_client, page, body="x" * 10)
    # One already over it (a lower limit since) can still be shortened.
    monkeypatch.setattr(pages, "PAGES_TOTAL_MAX", 4)
    _put(user_client, page, body="x" * 9)


# ---- two people --------------------------------------------------------------


def test_a_save_on_an_older_revision_changes_nothing(user_client):
    page = _page(user_client, body="one")
    second = _put(user_client, page, body="two")
    assert second["revision"] == 2
    assert _put(user_client, page, 409, body="three")["code"] == "page_changed"
    assert user_client.get(f"/api/pages/{page['id']}").json() == second


def test_a_save_that_changes_nothing_is_not_a_revision(user_client):
    page = _page(user_client, body="one")
    assert _put(user_client, page, title="Home lab", body="one") == page


def test_a_save_says_its_revision(user_client):
    page = _page(user_client)
    r = user_client.put(f"/api/pages/{page['id']}", json={"body": "x"})
    assert (r.status_code, _code(r.json())) == (422, "missing")


def test_in_a_workspace_a_viewer_reads_and_a_manager_writes(make_client):
    admin, viewer, manager = (make_client() for _ in range(3))
    for c, name in ((admin, "ada"), (viewer, "vic"), (manager, "max")):
        register(c, name)
        login(c, name)
    tenant = admin.post("/api/tenants", json={"name": "Team"}).json()["id"]
    join(admin, viewer, tenant, "vic", "viewer")
    join(admin, manager, tenant, "max", "manager")
    for c in (admin, viewer, manager):
        c.headers["X-Tenant-ID"] = tenant
    page = _page(admin, body="one")
    assert viewer.get("/api/pages").json() == [page]
    _page(viewer, status=403)
    _put(viewer, page, 403, body="two")
    assert viewer.delete(f"/api/pages/{page['id']}").status_code == 403
    assert _put(manager, page, body="two")["updated_by"] == "max"
    # Personal pages are elsewhere.
    del manager.headers["X-Tenant-ID"]
    assert manager.post("/api/personal").status_code == 200
    assert manager.get("/api/pages").json() == []


# ---- links -------------------------------------------------------------------


@pytest.fixture
def lab(api):
    """One record of every kind a page links."""
    site = api.site()
    net = api.network(site["id"])
    return {
        "site": site, "network": net, "host": api.host("nas-01"),
        "appliance": api.appliance(site["id"], kind="switch", name="sw-core"),
        "vip": api._post("/api/vips", {"hostname": "ingress", "ip": "10.0.0.9", "network_id": net["id"]}),
        "cluster": api._post("/api/clusters", {"name": "pve"}),
        "wifi": api._post("/api/wifis", {"ssid": "home | [2.4]"}),
        "page": _page(api.c, "Firewall rules"),
        "in-line-device": api._post(
            "/api/in-line-devices", {"name": "pp-rack", "kind": "patch_panel", "site_id": site["id"]}
        ),
    }


def _all_links(lab) -> str:
    return "\n".join(f"- [{kind}](ipmaze:{kind}/{row['id']})" for kind, row in lab.items())


def test_the_kinds_are_the_ones_tested(lab):
    from page_links import PAGE_LINK_KINDS

    assert set(PAGE_LINK_KINDS) == set(lab)


def test_a_link_of_every_kind_survives_a_backup(api, lab):
    body = _all_links(lab) + (
        f"\n\n[gone](ipmaze:host/{GONE}) | cell \\| ü 🦊"
        f"\n\n[by reference][n]\n\n[n]: ipmaze:host/{lab['host']['id']}"
    )
    _page(api.c, "Home lab", body)
    doc = api.c.get("/api/export").json()
    exported = next(p for p in doc["pages"] if p["title"] == "Home lab")
    assert "[gone](ipmaze:host/deleted)" in exported["body"]
    assert "[host](ipmaze:host/h_0)" in exported["body"] and "[n]: ipmaze:host/h_0" in exported["body"]
    for row in (*lab.values(), {"id": GONE}):
        assert row["id"] not in str(doc)

    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    assert (r.json()["warnings"], r.json()["imported"]["pages"]) == ([], 2)
    now = {
        kind: next(x["id"] for x in api.c.get(path).json())
        for kind, path in {
            "site": "/api/sites", "network": "/api/networks", "host": "/api/hosts",
            "appliance": "/api/appliances", "vip": "/api/vips", "cluster": "/api/clusters", "wifi": "/api/wifis",
            "in-line-device": "/api/in-line-devices",
        }.items()
    }
    pages = {p["title"]: p for p in api.c.get("/api/pages").json()}
    now["page"] = pages["Firewall rules"]["id"]
    expected = body.replace(GONE, "deleted")
    for kind, row in lab.items():
        assert now[kind] != row["id"]
        expected = expected.replace(row["id"], now[kind])
    assert pages["Home lab"]["body"] == expected
    # Saved again as it is, and exported the same.
    _put(api.c, pages["Home lab"], title="Home")
    assert api.c.get("/api/export").json()["pages"][0]["body"] == doc["pages"][0]["body"]


def test_a_link_an_import_cannot_resolve_is_a_warning(api):
    doc = api.c.get("/api/export").json()
    doc["pages"] = [{"_ref": "pg_0", "title": "Notes", "body": "[a](ipmaze:host/h_7) [b](ipmaze:page/pg_0)"}]
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    assert r.json()["warnings"] == [
        "Page 'Notes': link 'ipmaze:host/h_7' does not match any record, kept as a link to a deleted one"
    ]
    page = api.c.get("/api/pages").json()[0]
    assert page["body"] == f"[a](ipmaze:host/deleted) [b](ipmaze:page/{page['id']})"


@pytest.mark.parametrize("change, code", [
    ({"title": " "}, "import_row_invalid"),
    ({"body": "x" * 100_001}, "import_row_invalid"),
])
def test_an_import_refuses_what_a_save_would(api, change, code):
    doc = api.c.get("/api/export").json()
    doc["pages"] = [{"_ref": "pg_0", "title": "Notes", "body": "", **change}]
    r = api.c.post("/api/import", json=doc)
    assert (r.status_code, r.json()["code"]) == (422, code)


def test_an_import_replaces_the_pages_and_an_older_document_has_none(api):
    _page(api.c)
    doc = api.c.get("/api/export").json()
    del doc["pages"]
    assert api.c.post("/api/import", json=doc).status_code == 200
    assert api.c.get("/api/pages").json() == []


def test_a_page_never_keeps_a_record_from_being_deleted(api, lab):
    page = _page(api.c, body=_all_links(lab))
    assert api.c.delete(f"/api/hosts/{lab['host']['id']}").status_code == 200
    assert api.c.get(f"/api/pages/{page['id']}").json() == page


# ---- the workspace's life ----------------------------------------------------


def test_pages_follow_their_workspace(api, lab):
    page = _page(api.c, body=_all_links(lab))
    tenant = api.c.post("/api/personal/convert-to-tenant", json={"name": "Team"}).json()["id"]
    assert api.c.get("/api/pages").json()["code"] == "personal_workspace_missing"
    shared = api.c.get("/api/pages", headers={"X-Tenant-ID": tenant}).json()
    assert page["body"] in [p["body"] for p in shared]
    assert api.c.post(f"/api/tenants/{tenant}/convert-to-personal").status_code == 200
    assert page["body"] in [p["body"] for p in api.c.get("/api/pages").json()]
    assert api.c.delete("/api/personal").status_code == 200
    assert api.c.get("/api/pages").json() == []


def test_somebody_elses_page_is_not_found(make_client, user_client):
    page = _page(user_client)
    other = make_client()
    register(other, "eve")
    login(other, "eve")
    assert other.get(f"/api/pages/{page['id']}").status_code == 404
    _put(other, page, 404, body="x")
    assert other.delete(f"/api/pages/{page['id']}").status_code == 404
    assert user_client.get(f"/api/pages/{uuid4()}").json()["code"] == "page_not_found"


def test_a_shared_page_outlives_its_author(make_client):
    admin, manager = make_client(), make_client()
    for c, name in ((admin, "ada"), (manager, "max")):
        register(c, name)
        login(c, name)
    tenant = admin.post("/api/tenants", json={"name": "Team"}).json()["id"]
    join(admin, manager, tenant, "max", "manager")
    manager.headers["X-Tenant-ID"] = admin.headers["X-Tenant-ID"] = tenant
    page = _page(manager, body="kept")
    r = delete_account(manager)
    assert r.status_code == 200, r.text
    left = admin.get(f"/api/pages/{page['id']}").json()
    assert (left["body"], left["updated_by"], left["user_id"]) == ("kept", None, None)
