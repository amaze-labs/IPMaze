"""What bounds an import: one at a time in the process, one upload at a time
and a few an hour per user, two minutes to arrive, and ceilings on the rows
and on the structure of the document.

All but the rows act before the body is parsed: FastAPI reads and parses it
before the route or any dependency could refuse the request."""

import asyncio
import base64
import gc
import io
import json
import threading
import time
from pathlib import Path
from typing import get_args, get_origin

import pytest
from fastapi.testclient import TestClient

import main
import rate_limit
from routers import _import_document as document, transfer
from tests.conftest import Api, join, login, register

SCHEMA = "ipmaze-export-v1"
JSON = {"Content-Type": "application/json"}
# Not JSON: parsed, it is a 422 — so a 429 came before the parsing.
UNREADABLE = b"{not json"


def _doc(**lists) -> dict:
    return {"$schema": SCHEMA, **lists}


def _labels(n: int) -> list[dict]:
    return [{"_ref": f"l_{i}", "name": f"label-{i}"} for i in range(n)]


@pytest.fixture(autouse=True)
def _slot_is_free_after_each_test():
    yield
    assert not rate_limit._import_slot.locked()
    assert not rate_limit._import_uploads


@pytest.fixture
def busy():
    """Another import holds the slot."""
    with rate_limit.import_turn("someone-else"):
        yield


@pytest.fixture
def limited(monkeypatch):
    """The per-user limit on, at two imports an hour."""
    limiter = rate_limit.RateLimiter(capacity=2, window_seconds=3600.0)
    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(rate_limit, "import_limiter", limiter)
    return limiter


# ---- one at a time -------------------------------------------------------
def test_a_second_import_is_refused_before_its_body_is_read(user_client, busy):
    r = user_client.post("/api/import", content=UNREADABLE, headers=JSON)
    assert r.status_code == 429, r.text
    assert r.json()["code"] == "import_busy"
    assert int(r.headers["Retry-After"]) > 0
    assert r.headers["Cache-Control"] == "no-store"
    # Only imports take turns. (On SQLite any request can still wait for the
    # database while a large one is written.)
    assert user_client.get("/api/export").status_code == 200


def test_two_imports_at_once(user_client, monkeypatch):
    """The real thing: a second request while the route of the first runs."""
    running, finish = threading.Event(), threading.Event()
    check = transfer._check_mesh_networks

    def slow_check(payload):
        running.set()
        assert finish.wait(10)
        return check(payload)

    monkeypatch.setattr(transfer, "_check_mesh_networks", slow_check)
    answers = []
    first = threading.Thread(
        target=lambda: answers.append(user_client.post("/api/import", json=_doc(labels=_labels(1))))
    )
    first.start()
    try:
        assert running.wait(10)
        second = TestClient(user_client.app, cookies=user_client.cookies)
        assert second.post("/api/import", json=_doc()).json()["code"] == "import_busy"
    finally:
        finish.set()
        first.join(10)
    assert answers[0].status_code == 200, answers[0].text


@pytest.mark.parametrize(
    "body, status",
    [
        (json.dumps(_doc(labels=_labels(1))).encode(), 200),
        (UNREADABLE, 422),
        (json.dumps({"$schema": "other"}).encode(), 422),
        (json.dumps(_doc(labels=_labels(1) * 2)).encode(), 422),
    ],
    ids=["loaded", "not json", "wrong schema", "duplicate ref"],
)
def test_the_slot_is_free_again_whatever_the_answer(user_client, body, status):
    for _ in range(2):
        assert user_client.post("/api/import", content=body, headers=JSON).status_code == status
        assert not rate_limit._import_slot.locked()


def test_the_slot_is_free_again_after_a_crash(user_client, monkeypatch):
    def boom(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(transfer, "_check_mesh_networks", boom)
    c = TestClient(user_client.app, cookies=user_client.cookies, raise_server_exceptions=False)
    assert c.post("/api/import", json=_doc()).status_code == 500
    assert not rate_limit._import_slot.locked()


def test_the_slot_is_free_again_after_a_body_over_the_ceiling(user_client, monkeypatch):
    def chunks():  # no Content-Length: counted as it arrives
        for _ in range(33):
            yield b" " * 1024 * 1024

    r = user_client.post("/api/import", content=chunks(), headers=JSON)
    assert r.status_code == 413, r.text
    assert not rate_limit._import_slot.locked()


def test_a_document_is_gone_when_the_slot_is_free(user_client, monkeypatch):
    """A refused one too: the error it raised keeps it until a collection.
    The thread the route ran in still holds that error for a moment after it
    gave the answer: made longer here, so the collection can't miss it."""
    answer = asyncio.BaseEventLoop.call_soon_threadsafe

    def answer_then_linger(self, *args, **kwargs):
        handle = answer(self, *args, **kwargs)
        if threading.current_thread().name == "AnyIO worker thread":
            time.sleep(0.05)
        return handle

    monkeypatch.setattr(asyncio.BaseEventLoop, "call_soon_threadsafe", answer_then_linger)
    gc.collect()
    gc.disable()
    try:
        for labels, status in ((_labels(1), 200), (_labels(1) * 2, 422), ([{"_ref": "l_0"}], 422)):
            r = user_client.post("/api/import", json=_doc(labels=labels))
            assert r.status_code == status, r.text
            assert not [o for o in gc.get_objects() if type(o) is transfer.ImportPayload]
    finally:
        gc.enable()


# ---- someone who may not import never takes part -------------------------
def test_who_may_not_import_gets_their_own_answer_while_one_runs(
    client, user_client, make_client, limited, busy
):
    anonymous = make_client()
    assert anonymous.post("/api/import", json=_doc()).status_code == 401
    bad = anonymous.post(
        "/api/import", json=_doc(), headers={"Authorization": "Bearer ipmz_" + "0" * 43}
    )
    assert bad.status_code == 401


def test_a_workspace_manager_takes_no_slot_and_spends_nothing(user_client, make_client, monkeypatch):
    tid = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    join(user_client, bob, tid, "bob", "manager")

    def never(user_id):
        raise AssertionError("a caller who may not import took the slot")

    monkeypatch.setattr(main, "import_upload", never)
    r = bob.post("/api/import", json=_doc(), headers={"X-Tenant-ID": tid})
    assert r.status_code == 403, r.text


def test_a_read_token_takes_no_slot_and_spends_nothing(user_client, make_client, limited, busy):
    made = user_client.post("/api/users/me/api-tokens", json={"name": "reader", "scope": "read"})
    assert made.status_code in (200, 201), made.text
    reader = {"Authorization": f"Bearer {made.json()['token']}"}
    for _ in range(3):
        r = make_client().post("/api/import", json=_doc(), headers=reader)
        assert r.status_code == 403, r.text
        assert r.json()["code"] == "read_only_token"
    assert not limited._buckets


def test_every_path_the_router_takes_has_the_same_limits(user_client, busy):
    """The router matches a path with a final newline too."""
    assert user_client.post("/api/import%0A", json=_doc()).json()["code"] == "import_busy"


# ---- a few an hour per user ----------------------------------------------
def test_imports_are_limited_per_user(user_client, make_client, limited):
    for _ in range(2):
        assert user_client.post("/api/import", json=_doc()).status_code == 200
    r = user_client.post("/api/import", content=UNREADABLE, headers=JSON)
    assert r.status_code == 429, r.text
    assert r.json()["code"] == "rate_limited"
    assert int(r.headers["Retry-After"]) > 0
    assert not rate_limit._import_slot.locked()

    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    assert bob.post("/api/import", json=_doc()).status_code == 200


def test_a_busy_refusal_spends_nothing(user_client, limited):
    with rate_limit._import_slot:
        for _ in range(5):
            assert user_client.post("/api/import", json=_doc()).json()["code"] == "import_busy"
    assert not limited._buckets
    assert user_client.post("/api/import", json=_doc()).status_code == 200


def test_a_slot_taken_while_the_body_arrived_spends_nothing(user_client, limited, monkeypatch):
    check = main.check_marks

    def meanwhile(file, max_rows):
        check(file, max_rows)
        assert rate_limit._import_slot.acquire(blocking=False)

    monkeypatch.setattr(main, "check_marks", meanwhile)
    for _ in range(5):
        r = user_client.post("/api/import", content=UNREADABLE, headers=JSON)
        rate_limit._import_slot.release()
        assert r.status_code == 429 and r.json()["code"] == "import_busy", r.text
        assert int(r.headers["Retry-After"]) > 0


def test_a_refused_document_is_counted(user_client, limited):
    for _ in range(2):
        assert user_client.post("/api/import", content=UNREADABLE, headers=JSON).status_code == 422
    assert user_client.post("/api/import", json=_doc()).json()["code"] == "rate_limited"


def test_no_limit_when_rate_limiting_is_off(user_client, limited, monkeypatch):
    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", False)
    for _ in range(4):
        assert user_client.post("/api/import", json=_doc()).status_code == 200


# ---- the body arrives on its own time ------------------------------------
GONE = {"type": "http.disconnect"}


@pytest.fixture
def spools(monkeypatch):
    """The temporary files the middleware opened."""
    opened = []
    make = main.SpooledTemporaryFile

    def tracked(*args, **kwargs):
        opened.append(make(*args, **kwargs))
        return opened[-1]

    monkeypatch.setattr(main, "SpooledTemporaryFile", tracked)
    yield opened
    assert all(f.closed for f in opened)


def _through_the_middleware(monkeypatch, messages, app, user="a-user", max_bytes=1000):
    """Send `messages` to the middleware as an import by someone who may run
    one; after the last, the client says nothing more. A callable is run in
    its place, before the next message. Returns what was sent back."""

    async def importer(scope):
        return user

    monkeypatch.setattr(main, "_importer", importer)
    pending, sent = list(messages), []

    async def receive():
        while pending and callable(pending[0]):
            pending.pop(0)()
        if pending[:1] == [GONE]:
            return GONE
        if pending:
            return pending.pop(0)
        await asyncio.Event().wait()

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "POST", "path": "/api/import",
             "headers": [(b"content-type", b"application/json")]}
    middleware = main.BodySizeLimitMiddleware(app, max_bytes=100, import_max_bytes=max_bytes)
    asyncio.run(asyncio.wait_for(middleware(scope, receive, send), 10))
    return sent


def _part(body: bytes, more: bool) -> dict:
    return {"type": "http.request", "body": body, "more_body": more}


async def _never(scope, receive, send):
    raise AssertionError("the app saw an unfinished document")


def _code(sent) -> tuple[int, str]:
    return sent[0]["status"], json.loads(sent[1]["body"])["code"]


def test_a_body_on_its_way_holds_nobody_up(user_client, monkeypatch, spools):
    """Another user imports from start to end while the first one uploads."""
    seen = []

    def someone_else():
        seen.append(user_client.post("/api/import", json=_doc(labels=_labels(1))).status_code)

    async def app(scope, receive, send):
        seen.append(await receive())

    real = main._importer
    other = threading.Thread(target=someone_else)

    def meanwhile():
        monkeypatch.setattr(main, "_importer", real)
        assert not rate_limit._import_slot.locked()
        other.start()
        other.join(10)

    _through_the_middleware(monkeypatch, [_part(b"{", True), meanwhile, _part(b"}", False)], app)
    assert seen == [200, _part(b"{}", False)]


def test_one_upload_at_a_time_per_user(monkeypatch, limited, spools):
    codes = []

    def again(user):
        with pytest.raises(rate_limit.ApiError) as refused, rate_limit.import_upload(user):
            pass
        codes.append(refused.value.code)

    async def app(scope, receive, send):
        await receive()

    parts = [_part(b"{", True), lambda: again("a-user"), _part(b"}", False)]
    _through_the_middleware(monkeypatch, parts, app)
    assert codes == ["import_busy"]
    # The refused one was free: one of the two of this hour is left.
    assert limited.has_token("import:user:a-user")


def test_a_body_that_never_ends_is_cut_off_and_counted(monkeypatch, limited, spools):
    monkeypatch.setattr(main, "IMPORT_UPLOAD_SECONDS", 0.05)
    for _ in range(2):
        sent = _through_the_middleware(monkeypatch, [_part(b"{", True)], _never)
        assert _code(sent) == (408, "import_upload_timeout")
        assert (b"connection", b"close") in sent[0]["headers"]
    sent = _through_the_middleware(monkeypatch, [_part(b"{", True)], _never)
    assert _code(sent) == (429, "rate_limited")
    assert len(spools) == 2


def test_a_client_that_leaves_is_counted(monkeypatch, limited, spools):
    seen = []

    async def app(scope, receive, send):
        assert not rate_limit._import_slot.locked()
        seen.append(await receive())

    for _ in range(2):
        _through_the_middleware(monkeypatch, [_part(b"{", True), GONE], app)
    assert seen == [GONE, GONE]
    sent = _through_the_middleware(monkeypatch, [_part(b"{", True), GONE], app)
    assert _code(sent) == (429, "rate_limited")


def test_a_body_over_the_ceiling_leaves_no_file(monkeypatch, spools):
    sent = _through_the_middleware(monkeypatch, [_part(b" " * 600, True)] * 2, _never)
    assert _code(sent) == (413, "request_body_too_large")
    assert len(spools) == 1


def test_a_disk_that_is_full_leaves_no_file(monkeypatch, spools):
    async def full(self, data):
        raise OSError("No space left on device")

    monkeypatch.setattr(main.UploadFile, "write", full)
    with pytest.raises(OSError):
        _through_the_middleware(monkeypatch, [_part(b"{}", False)], _never)
    assert len(spools) == 1


@pytest.mark.parametrize("spool_bytes", [1, 1024], ids=["on disk", "in memory"])
def test_the_app_gets_the_whole_body_with_the_slot_and_no_file(monkeypatch, spools, spool_bytes):
    seen = []

    async def app(scope, receive, send):
        assert rate_limit._import_slot.locked()
        assert spools[0].closed
        assert scope[document.IMPORT_TURN]
        seen.append(await receive())

    monkeypatch.setattr(main, "IMPORT_SPOOL_BYTES", spool_bytes)
    parts = [_part(b'{"a":', True), _part(b"", True), _part(b"1}", False)]
    _through_the_middleware(monkeypatch, parts, app)
    assert seen == [_part(b'{"a":1}', False)]


# ---- the structure of one document ---------------------------------------
TRICKY = 'rack 4, shelf [b] {spare}: "old", C:\\docs\\, \U0001f3e0 ' * 8


def _full(annotation, text=TRICKY):
    """A value of the type with nothing left out."""
    bare = document._bare(annotation)
    if get_origin(bare) is list:
        return [_full(get_args(bare)[0], text)] * 2
    if document._is_model(bare):
        return {f.alias or k: _full(f.annotation, text) for k, f in bare.model_fields.items()}
    return {bool: True, int: 7, float: 1.5}.get(bare, text)


def _marks(body: bytes) -> int:
    return document.count_marks(io.BytesIO(body))


LISTS = [
    name for name, field in transfer.ImportPayload.model_fields.items()
    if "List[" in str(field.annotation)
]


def _items(value) -> int:
    """The items of every list inside a value."""
    if isinstance(value, dict):
        return sum(map(_items, value.values()))
    return len(value) + sum(map(_items, value)) if isinstance(value, list) else 0


def _without_items(value):
    """The value with every list in it empty."""
    if isinstance(value, dict):
        return {k: _without_items(v) for k, v in value.items()}
    return [] if isinstance(value, list) else value


@pytest.mark.parametrize("name", LISTS)
def test_a_full_document_at_the_row_ceiling_has_room(name):
    """Any list alone, every field and list of every row filled in, long
    descriptions full of commas and brackets."""
    row = _full(get_args(transfer.ImportPayload.model_fields[name].annotation)[0])
    per_row = (_marks(json.dumps([row] * 11).encode()) - _marks(json.dumps([row]).encode())) / 10
    assert per_row <= (1 + _items(row)) * document.MARKS_PER_ROW * 0.9, (name, per_row)
    alone = _without_items(row)
    assert _marks(json.dumps([alone, alone]).encode()) / 2 <= document.MARKS_PER_ROW * 0.9, name


def test_a_large_full_document_is_accepted(user_client, monkeypatch):
    """The real thing, at its row ceiling: the text and the photos of a
    document are no structure."""
    n = 300
    photo = base64.b64encode(b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 400).decode()
    text = TRICKY[:400]
    doc = _doc(
        sites=[{"_ref": f"s_{i}", "name": f"Site {i}", "description": text, "image_base64": photo,
                "latitude": 1.5, "longitude": 2.5, "color": "yellow"} for i in range(5)],
        networks=[{"_ref": f"n_{i}", "subnet": f"10.20.{i}.0/24", "description": text,
                   "gateway": f"10.20.{i}.1", "dhcp_start": f"10.20.{i}.10", "dhcp_end": f"10.20.{i}.90",
                   "dhcp_dns": ["192.0.2.1", "192.0.2.2"], "vlan": i + 1, "kind": "site",
                   "site_ref": f"s_{i % 5}", "wifi_refs": [], "external_source": "sync",
                   "external_id": f"net-{i}"} for i in range((n - 5) // 3)],
    )
    monkeypatch.setattr(transfer, "MAX_IMPORT_ROWS", 5 + 3 * ((n - 5) // 3))
    r = user_client.post(
        "/api/import", content=json.dumps(doc, ensure_ascii=False, indent=2).encode(), headers=JSON
    )
    assert r.status_code == 200, r.text
    assert {s["description"] for s in user_client.get("/api/sites").json()} == {text}


FILLERS = {
    "lists": b"[]",
    "objects": b'{"a":1}',
    "strings": b'"a"',
    "numbers": b"1",
}


@pytest.mark.parametrize("filler", FILLERS.values(), ids=FILLERS)
def test_more_structure_than_the_rows_need_is_refused(user_client, monkeypatch, filler):
    """Wherever it is, a key the import ignores included: it costs the same."""
    monkeypatch.setattr(transfer, "MAX_IMPORT_ROWS", 10)
    limit = 10 * document.MARKS_PER_ROW
    many = b"[" + b",".join([filler] * (limit + 1)) + b"]"
    for body in (b'{"x":' + many + b"}", b'{"labels":[{"_ref":' + many + b"}]}", many):
        r = user_client.post("/api/import", content=body, headers=JSON)
        assert r.status_code == 413, r.text
        assert r.json()["code"] == "import_too_many_values"
        assert r.json()["params"] == {"count": _marks(body), "limit": limit}


def test_many_keys_count_too(user_client, monkeypatch):
    monkeypatch.setattr(transfer, "MAX_IMPORT_ROWS", 10)
    body = json.dumps({f"k{i}": i for i in range(5 * document.MARKS_PER_ROW + 25)}).encode()
    r = user_client.post("/api/import", content=body, headers=JSON)
    assert r.json()["code"] == "import_too_many_values", r.text


@pytest.mark.parametrize("chunk", [1, 2, 3, 7, 64 * 1024])
def test_marks_inside_strings_do_not_count(monkeypatch, chunk):
    """Whatever the read ends on: a quote, a backslash, half a character."""
    monkeypatch.setattr(document, "_CHUNK", chunk)
    values = [TRICKY, "\\", '\\"', '"', '\\\\"[', "", "[{,:", {"[{,:\"": ["é,", "∀["]}]
    for ascii_only in (True, False):
        # The list's brackets, 7 commas; the object, its colon, its list, 1 comma.
        assert _marks(json.dumps(values, ensure_ascii=ascii_only).encode()) == 1 + 7 + 1 + 1 + 1 + 1


@pytest.mark.parametrize("encoding", ["utf-16", "utf-32"])
def test_a_document_is_utf_8(user_client, encoding):
    """The count reads bytes: any other encoding is refused, not misread."""
    r = user_client.post("/api/import", content=json.dumps(_doc()).encode(encoding), headers=JSON)
    assert r.status_code == 422, r.text


def test_a_byte_order_mark_is_accepted(user_client):
    r = user_client.post("/api/import", content=json.dumps(_doc()).encode("utf-8-sig"), headers=JSON)
    assert r.status_code == 200, r.text


# ---- what a wrong document is told ---------------------------------------
def test_a_list_stops_at_its_first_wrong_row(user_client):
    """One error per list, not one per row, and without what was sent."""
    bad = {"_ref": 1, "name": "a-secret"}
    r = user_client.post("/api/import", json=_doc(labels=[bad] * 50, wifis=[bad] * 50))
    assert r.status_code == 422, r.text
    assert {tuple(e["loc"][:3]) for e in r.json()["detail"]} == {
        ("body", "labels", 0), ("body", "wifis", 0)
    }
    assert "a-secret" not in r.text


@pytest.mark.parametrize("value", [[], {}, [[1]], {"a": {"b": 1}}])
def test_a_list_or_an_object_is_no_single_value(user_client, value):
    for name, row in (
        ("sites", {"_ref": "s_0", "name": "a", "icon_emoji": value}),
        ("networks", {"_ref": "n_0", "subnet": "10.20.0.0/24", "dhcp_dns": [value]}),
        ("appliances", {"panel_layout": {"blocks": [{"first": 1, "last": 2, "holes": [value]}]}}),
    ):
        r = user_client.post("/api/import", json=_doc(**{name: [row]}))
        assert r.status_code == 422, r.text
        (error,) = r.json()["detail"]
        assert error["type"] == "single_value_expected"
        assert error["loc"][:3] == ["body", name, 0]


DEMO = json.loads((Path(__file__).parents[2] / "docs" / "demo-workspace.json").read_text())
# One character past the first 65,536 makes Python hold four bytes for each.
LONG = "x" * 200_000 + "\U0001f3e0"
SMALL_ANSWER = 4_000


def _text_fields():
    """Every text of every list of the document, one inside a list included."""
    for name in LISTS:
        row = document._bare(get_args(document._bare(transfer.ImportPayload.model_fields[name].annotation))[0])
        for key, field in row.model_fields.items():
            bare = document._bare(field.annotation)
            many = get_origin(bare) is list
            if (document._bare(get_args(bare)[0]) if many else bare) is str:
                yield name, field.alias or key, many


@pytest.mark.parametrize("name, key, many", list(_text_fields()))
def test_an_answer_never_repeats_a_long_text(user_client, name, key, many):
    """Whatever field it is in, a document's text is not in the answer whole."""
    rows = DEMO[name]
    at = next((i for i, row in enumerate(rows) if row.get(key)), 0)
    changed = [*rows[:at], {**rows[at], key: [LONG] if many else LONG}, *rows[at + 1:]]
    r = user_client.post("/api/import", json={**DEMO, name: changed})
    # An emoji the import can't use is dropped, never a reason to refuse.
    assert r.status_code == (200 if key == "icon_emoji" else 422), r.text[:300]
    assert len(r.content) < SMALL_ANSWER


def test_nor_the_text_of_the_document_itself(user_client):
    assert user_client.post("/api/import", json={"$schema": LONG}).status_code == 422
    for doc in ({"$schema": LONG}, {"$schema": SCHEMA, "exported_by": LONG, LONG: LONG}):
        assert len(user_client.post("/api/import", json=doc).content) < SMALL_ANSWER


def test_a_reference_may_be_as_long_as_its_limit(user_client):
    ref = "r" * transfer._REF_MAX
    doc = _doc(labels=[{"_ref": ref, "name": "a"}], hosts=[
        {"_ref": "h_0", "hostname": "web-1", "kind": "physical", "label_refs": [ref]},
    ])
    assert user_client.post("/api/import", json=doc).status_code == 200
    doc["hosts"][0]["label_refs"] = [ref + "r"]
    r = user_client.post("/api/import", json=doc)
    (error,) = r.json()["detail"]
    assert (error["type"], error["loc"]) == ("string_too_long", ["body", "hosts", 0, "label_refs", 0])


def test_the_warnings_of_an_import_are_counted_past_a_ceiling(user_client, monkeypatch):
    monkeypatch.setattr(transfer, "_WARNINGS_MAX", 3)

    def doc(n):  # a parent on a host that is no VM: dropped, and said
        hosts = [{"_ref": f"h_{i}", "hostname": f"node-{i}", "kind": "physical"} for i in range(n + 1)]
        return _doc(hosts=[hosts[0], *({**h, "parent_host_refs": ["h_0"]} for h in hosts[1:])])

    warnings = user_client.post("/api/import", json=doc(3)).json()["warnings"]
    assert len(warnings) == 3 and "more" not in warnings[-1]
    warnings = user_client.post("/api/import", json=doc(5)).json()["warnings"]
    assert len(warnings) == 4 and warnings[-1] == "… and 2 more"


# ---- only JSON -----------------------------------------------------------
@pytest.mark.parametrize("content_type", [
    None, "", "application/x-www-form-urlencoded", "text/plain", "application/octet-stream", "text/json",
])
def test_a_document_not_sent_as_json_is_refused_before_it_arrives(user_client, limited, monkeypatch, content_type):
    monkeypatch.setattr(main.BodySizeLimitMiddleware, "_store_body", None)  # never read
    headers = {} if content_type is None else {"Content-Type": content_type}
    for _ in range(3):  # and not counted
        r = user_client.post("/api/import", content=b"\0" * 1000, headers=headers)
        assert (r.status_code, r.json()["code"]) == (415, "import_not_json")
        assert "application/json" in r.json()["detail"]


@pytest.mark.parametrize("content_type", [
    "application/json; charset=utf-8", "Application/JSON", "application/vnd.example+json",
])
def test_any_json_type_is_read(user_client, content_type):
    r = user_client.post("/api/import", content=json.dumps(_doc()), headers={"Content-Type": content_type})
    assert r.status_code == 200, r.text


# ---- the rows of one document --------------------------------------------
def test_a_document_over_the_row_ceiling_changes_nothing(user_client, monkeypatch):
    Api(user_client).site("site-a")
    monkeypatch.setattr(transfer, "MAX_IMPORT_ROWS", 5)
    r = user_client.post("/api/import", json=_doc(labels=_labels(6)))
    assert r.status_code == 413, r.text
    assert r.json()["code"] == "import_too_many_rows"
    assert r.json()["params"] == {"count": 6, "limit": 5}
    assert "6" in r.json()["detail"] and "5" in r.json()["detail"]
    assert [s["name"] for s in user_client.get("/api/sites").json()] == ["site-a"]

    r = user_client.post("/api/import", json=_doc(labels=_labels(5)))
    assert r.status_code == 200, r.text


def test_every_list_counts_the_links_of_a_row_too(user_client, monkeypatch):
    doc = _doc(
        labels=_labels(3),
        hosts=[{"_ref": "h_0", "hostname": "web-1", "kind": "physical", "label_refs": ["l_0", "l_1", "l_2"]}],
    )
    monkeypatch.setattr(transfer, "MAX_IMPORT_ROWS", 6)
    r = user_client.post("/api/import", json=doc)
    assert r.json()["params"] == {"count": 7, "limit": 6}, r.text
    monkeypatch.setattr(transfer, "MAX_IMPORT_ROWS", 7)
    assert user_client.post("/api/import", json=doc).status_code == 200


def test_the_ceiling_comes_before_the_rows_are_validated(user_client, monkeypatch):
    monkeypatch.setattr(transfer, "MAX_IMPORT_ROWS", 5)
    r = user_client.post("/api/import", json=_doc(labels=[{"nonsense": True}] * 6))
    assert r.json()["code"] == "import_too_many_rows"


def test_values_of_the_wrong_type_are_still_a_422(user_client):
    for lists in ({"labels": 3}, {"hosts": [1, None]}, {"hosts": [{"label_refs": 7}]}):
        r = user_client.post("/api/import", json=_doc(**lists))
        assert r.status_code == 422, r.text


def test_every_list_of_the_document_is_counted():
    """A new list, or a new list inside a row, counts without anyone naming it."""
    doc = {name: _full(transfer.ImportPayload.model_fields[name].annotation) for name in LISTS}
    count = transfer._reader.count_rows(json.dumps(doc).encode())
    assert count == _items(doc)
    # Two rows a list, and what is inside some of them.
    assert count > 2 * len(LISTS)
    panel = doc["appliances"][0]["panel_layout"]
    assert _items(panel) == 2 + 2 * 2


# ---- written in batches --------------------------------------------------
def test_a_document_larger_than_a_batch_keeps_its_links(user_client, monkeypatch):
    """Rows are written a batch at a time: what one row says of another holds
    whichever batches the two land in."""
    monkeypatch.setattr(transfer, "_IMPORT_BATCH", 3)
    n = 10
    doc = _doc(
        sites=[{"_ref": "s_0", "name": "site-a"}],
        labels=_labels(n),
        clusters=[{"_ref": "c_0", "name": "cluster-a", "type": "Proxmox VE"}],
        networks=[{"_ref": "n_0", "site_ref": "s_0", "name": "lan", "subnet": "10.20.0.0/24"}],
        hosts=[
            # Every VM before the node it runs on.
            *({"_ref": f"h_{i}", "hostname": f"vm-{i}", "kind": "virtual", "label_refs": [f"l_{i}"],
               "parent_host_ref": f"h_{n + i}", "parent_host_refs": [f"h_{n + i}"]} for i in range(n)),
            *({"_ref": f"h_{n + i}", "hostname": f"node-{i}", "kind": "physical",
               "cluster_ref": "c_0"} for i in range(n)),
        ],
        interfaces=[
            {"_ref": f"i_{i}", "host_ref": f"h_{n}", "name": f"eth{i}"} for i in range(n)
        ],
        bonds=[{"_ref": "b_0", "name": "bond0", "mode": "active-backup", "host_ref": f"h_{n}",
                "member_refs": ["i_7", "i_2"]}],
    )
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    out = user_client.get("/api/export").json()

    name = {h["_ref"]: h["hostname"] for h in out["hosts"]}
    label = {l["_ref"]: l["name"] for l in out["labels"]}
    vms = {h["hostname"]: h for h in out["hosts"] if h["kind"] == "virtual"}
    assert len(vms) == n
    for i in range(n):
        vm = vms[f"vm-{i}"]
        assert name[vm["parent_host_ref"]] == f"node-{i}"
        assert [name[p] for p in vm["parent_host_refs"]] == [f"node-{i}"]
        assert [label[l] for l in vm["label_refs"]] == [f"label-{i}"]
    iface = {i["_ref"]: i["name"] for i in out["interfaces"]}
    (bond,) = out["bonds"]
    assert [iface[m] for m in bond["member_refs"]] == ["eth7", "eth2"]
    # An older document names no device: one is made, called like the bond.
    assert iface[bond["interface_ref"]] == "bond0"


def test_the_answer_counts_every_list_of_the_document(user_client):
    r = user_client.post("/api/import", json=DEMO)
    assert r.status_code == 200, r.text
    assert r.json()["imported"] == {name: len(DEMO[name]) for name in LISTS}
