"""A host's SSH options (#618): carried by the CRUD, the overview and export /
import, and never repeated by an error. The rule itself: test_ssh_options.py."""

import logging

import pytest
from sqlmodel import Session, select

import dependencies
from models import Host
from tests.conftest import login, register

OPTIONS = "User pi\nPort 2222\nIdentityFile ~/.ssh/id_ed25519\nProxyJump alice@bastion"
MARKER = "MARKERabcdef0123456789"
PRIVATE_KEY = f"-----BEGIN OPENSSH PRIVATE KEY-----\n{MARKER}\n-----END OPENSSH PRIVATE KEY-----\n"


def _another(make_client, name: str):
    c = make_client()
    register(c, name)
    login(c, name)
    return c


def _codes(r) -> list[tuple[str, list]]:
    assert r.status_code == 422, r.text
    return [(e["type"], e["loc"]) for e in r.json()["detail"]]


def test_none_unless_written(api):
    assert api.host("srv-01")["ssh_options"] is None
    [row] = api.c.get("/api/hosts/overview").json()
    assert row["ssh_options"] is None


def test_stored_normalised_and_read_back(api):
    h = api.host("srv-01", ssh_options="  user pi\r\n\r\n\tPORT 2222\r\n")
    assert h["ssh_options"] == "User pi\nPort 2222"
    assert api.c.get(f"/api/hosts/{h['id']}").json()["ssh_options"] == "User pi\nPort 2222"
    assert api.c.get("/api/hosts").json()[0]["ssh_options"] == "User pi\nPort 2222"
    [row] = api.c.get("/api/hosts/overview").json()
    assert row["ssh_options"] == "User pi\nPort 2222"


@pytest.mark.parametrize("empty", [None, "", " \n "])
def test_an_update_keeps_them_unless_told(api, empty):
    h = api.host("srv-01", ssh_options=OPTIONS)
    url = f"/api/hosts/{h['id']}"
    # A client that doesn't know the field.
    assert api.c.put(url, json={"description": "x"}).json()["ssh_options"] == OPTIONS
    assert api.c.put(url, json={"ssh_options": "User root"}).json()["ssh_options"] == "User root"
    r = api.c.put(url, json={"ssh_options": empty})
    assert r.status_code == 200 and r.json()["ssh_options"] is None


@pytest.mark.parametrize("text, code", [
    ("ProxyCommand x", "ssh_option_not_allowed"),
    ("User=pi", "ssh_option_malformed"),
    ("Port 0", "ssh_option_value_invalid"),
    ("User a\nUser b", "ssh_option_repeated"),
    ("User pi" + " " * 1024, "ssh_options_too_long"),
])
def test_refused_with_one_code_everywhere(api, text, code):
    h = api.host("srv-01", ssh_options="User pi")
    doc = api.c.get("/api/export").json()
    doc["hosts"][0]["ssh_options"] = text
    assert _codes(api.c.post("/api/hosts", json={"hostname": "srv-02", "ssh_options": text})) == [
        (code, ["body", "ssh_options"])]
    assert _codes(api.c.put(f"/api/hosts/{h['id']}", json={"ssh_options": text})) == [
        (code, ["body", "ssh_options"])]
    assert _codes(api.c.post("/api/import", json=doc)) == [(code, ["body", "hosts", 0, "ssh_options"])]
    # Nothing was written.
    assert [x["ssh_options"] for x in api.c.get("/api/hosts").json()] == ["User pi"]


def test_a_stored_text_that_no_longer_passes_can_be_read_and_put_right(api):
    """Changed outside the app, or stored before the list got shorter: one such
    host must not take the whole list down."""
    h = api.host("srv-01")
    with Session(dependencies.engine) as session:
        row = session.exec(select(Host)).one()
        row.ssh_options = "ProxyCommand x"
        session.add(row)
        session.commit()
    url = f"/api/hosts/{h['id']}"
    assert api.c.get(url).json()["ssh_options"] == "ProxyCommand x"
    assert [x["ssh_options"] for x in api.c.get("/api/hosts").json()] == ["ProxyCommand x"]
    assert api.c.put(url, json={"description": "x"}).status_code == 200
    assert api.c.put(url, json={"ssh_options": "User pi"}).json()["ssh_options"] == "User pi"


def test_export_import(api, make_client):
    api.host("srv-01", ssh_options=OPTIONS)
    api.host("srv-02")
    doc = api.c.get("/api/export").json()
    assert {h["hostname"]: h["ssh_options"] for h in doc["hosts"]} == {"srv-01": OPTIONS, "srv-02": None}

    other = _another(make_client, "carol")
    assert other.post("/api/import", json=doc).status_code == 200
    assert {h["hostname"]: h["ssh_options"] for h in other.get("/api/hosts").json()} == {
        "srv-01": OPTIONS, "srv-02": None}

    # A document from before the field.
    for h in doc["hosts"]:
        del h["ssh_options"]
    assert other.post("/api/import", json=doc).status_code == 200
    assert {h["ssh_options"] for h in other.get("/api/hosts").json()} == {None}


def test_another_workspace_never_sees_them(api, make_client):
    h = api.host("srv-01", ssh_options=OPTIONS)
    other = _another(make_client, "mallory")
    assert other.get(f"/api/hosts/{h['id']}").status_code == 404
    assert other.put(f"/api/hosts/{h['id']}", json={"ssh_options": "User x"}).status_code == 404
    for path in ("/api/hosts", "/api/hosts/overview", "/api/export"):
        assert "bastion" not in other.get(path).text


def test_a_pasted_private_key_never_comes_back(api, caplog):
    h = api.host("srv-01")
    doc = api.c.get("/api/export").json()
    doc["hosts"][0]["ssh_options"] = PRIVATE_KEY
    body = {"hostname": "srv-02", "ssh_options": PRIVATE_KEY}
    with caplog.at_level(logging.DEBUG):
        answers = [
            api.c.post("/api/hosts", json=body),
            api.c.put(f"/api/hosts/{h['id']}", json={"ssh_options": PRIVATE_KEY}),
            api.c.post("/api/import", json=doc),
            # The wrong type, and a longer text.
            api.c.post("/api/hosts", json={**body, "ssh_options": [PRIVATE_KEY]}),
            api.c.post("/api/hosts", json={**body, "ssh_options": PRIVATE_KEY * 20}),
            # An error about something else: its input is everything around it.
            api.c.post("/api/hosts", json={"ssh_options": PRIVATE_KEY}),
            api.c.post("/api/hosts", json=[body]),
        ]
    for r in answers:
        assert r.status_code == 422, r.text
        assert MARKER not in r.text and "PRIVATE KEY" not in r.text
    assert MARKER not in caplog.text
    assert answers[0].json()["detail"][0]["input"] == "…"


def test_other_fields_are_still_repeated(api):
    r = api.c.post("/api/hosts", json={"hostname": "srv-01", "kind": "toaster", "ssh_options": "User pi"})
    assert [e["input"] for e in r.json()["detail"]] == ["toaster"]
