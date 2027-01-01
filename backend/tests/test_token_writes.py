"""What a limited token may change (#688).

Nets under the table of `token_writes.py`: every route that writes is covered
or closed here by name; every field of every body belongs to a property; and
without one of the properties a request needs it is refused, the database as
it was. The rest makes every kind of write there is, with a token that reads
all it writes and with one that reads none of it."""
import json
from uuid import UUID, uuid4

import pytest
from fastapi.routing import APIRoute
from sqlmodel import Session, SQLModel, select

import models as m
import token_limits as t
import token_writes as tw
from tests.test_authorization_matrix import DEMO, _ids_for, _me
from tests.test_token_limits import _code, _engine, _models_in, add_cloud, missing_rules

AREAS = frozenset(t.AREAS)
WRITABLE = frozenset(t.PROPERTIES) - t.READ_ONLY

# Routes that write a workspace's data and that no limited token can use.
CLOSED = {
    ("POST", "/api/import"),
    ("POST", "/api/sites/{site_id}/agent/report"),
    ("PUT", "/api/sites/{site_id}/public-ip"),
    ("POST", "/api/token-limits/preview"),
    ("PUT", "/api/wifi-vault"),
    ("POST", "/api/wifi-vault/disable"),
    ("POST", "/api/wifi-vault/reset"),
}


def limits(show=frozenset(t.PROPERTIES), less=(), alias=()) -> t.Limits:
    """All that can be written, but for `less`: properties, "hosts:create"…"""
    return t.Limits(
        AREAS, frozenset(show) - set(alias), frozenset(alias), WRITABLE - set(less),
        *(frozenset(a for a in AREAS if f"{a}:{verb}" not in less) for verb in ("create", "delete")),
    )


def _fields(fields, path=()):
    for name, known in fields.items():
        yield (*path, name), known
        yield from _fields(known.fields or {}, (*path, name))


def _body(path, value):
    """`value` at `path`, where every object on the way is in a list."""
    for name in reversed(path):
        value = {name: value if path[-1] == name else [value]}
    return value


# ------------------------------------------------------------- the table


def _write_routes(app) -> dict[tuple[str, str], APIRoute]:
    from dependencies import get_context
    from openapi_contract import _calls

    return {
        (method, r.path_format): r
        for r in app.routes if isinstance(r, APIRoute) and get_context in _calls(r)
        for method in r.methods - {"GET", "HEAD", "OPTIONS"}
    }


def test_every_write_route_is_covered_or_closed_by_name(app):
    routes = _write_routes(app)
    assert routes.keys() - tw.WRITES.keys() == CLOSED
    assert tw.WRITES.keys() <= routes.keys()


def test_every_field_of_every_body_belongs_to_a_property(app):
    wrong = []

    def walk(where, model, fields):
        names = set(model.model_fields)
        for name, info in model.model_fields.items():
            if info.alias or info.validation_alias:
                wrong.append(f"{where}: {name} has another name too")
            nested = list(_models_in(info.annotation))
            inside = fields[name].fields if name in fields else None
            if nested and inside is None and nested != [m.PanelLayout]:
                wrong.append(f"{where}.{name}: what it holds isn't in the table")
            if inside is not None:
                walk(f"{where}.{name}", nested[0], inside)
        if names != set(fields):
            wrong.append(f"{where}: {sorted(names ^ set(fields))}")

    for key, route in _write_routes(app).items():
        if key in tw.WRITES:
            write = tw.WRITES[key]
            if route.body_field is None:
                assert not write.fields, key
            else:
                walk(" ".join(key), next(_models_in(route.body_field.field_info.annotation)), write.fields)
            assert {q.alias for q in route.dependant.query_params} == set(write.query), key
    assert wrong == []


def test_every_field_of_every_answer_to_a_write_has_a_rule(app):
    routes, wrong, seen = _write_routes(app), [], set()
    for key, write in tw.WRITES.items():
        if write.shape not in (None, "BondConnect"):
            for model in _models_in(routes[key].response_model):
                missing_rules(model, write.shape, seen, wrong)
    assert len(seen) > 15 and wrong == []


def test_every_property_can_be_written_or_never():
    used = set()
    for write in tw.WRITES.values():
        used |= {*write.needs}
        assert {*write.reads, *write.shown} <= t.PROPERTIES.keys() | AREAS
        assert set(write.whole) <= write.fields.keys()
        for _, known in _fields(write.fields):
            used |= {*known.needs}
            assert {*known.reads, *known.seen_with} <= t.PROPERTIES.keys() | AREAS
    assert {n for n in used if ":" not in n} == WRITABLE
    assert {n for n in used if ":" in n} == {f"{a}:{verb}" for a in AREAS - t.NO_RECORDS for verb in ("create", "delete")}


# ------------------------------------------------------------ the callers


@pytest.fixture(params=["user", "workspace"])
def writer(request, user_client, make_client):
    """`writer(limits)`, then `writer.call(method, path, body, ids)` with a
    token that has them."""
    if request.param == "user":
        path, scope = "/api/users/me/api-tokens", {"scope": "read-write"}
        model, tenant = m.UserApiToken, None
    else:
        tenant = user_client.post("/api/tenants", json={"name": "lab"}).json()["id"]
        path, scope = f"/api/tenants/{tenant}/tokens", {"role": "manager"}
        model = m.TenantToken
    created = user_client.post(path, json={"name": "sync", **scope})
    assert created.status_code == 201, created.text
    token, token_id = created.json()["token"], UUID(created.json()["id"])
    caller = make_client()

    def set_limits(chosen):
        with Session(_engine()) as s:
            row = s.get(model, token_id)
            row.limits = chosen.stored() if chosen else None
            s.add(row)
            s.commit()

    def call(method, path, body=None, params=None, **ids):
        kwargs = {} if body is None else {"json": body}
        return caller.request(
            method, path.format(**ids), params=params, headers={"Authorization": f"Bearer {token}"}, **kwargs,
        )

    headers = {"X-Tenant-ID": tenant} if tenant else {}

    def demo():
        r = user_client.post("/api/import", json=json.loads(DEMO.read_text()), headers=headers)
        assert r.status_code == 200, r.text
        owner = _me(user_client)
        return lambda names: _ids_for(names, owner, UUID(tenant) if tenant else None)

    set_limits.call, set_limits.demo, set_limits.token = call, demo, token
    set_limits.raw, set_limits.headers = caller, headers
    return set_limits


def _data() -> dict:
    """Everything in the database but the tokens' own bookkeeping."""
    skip = {"user_api_token", "tenant_token", "token_address", "audit_log", "audit_event"}
    with _engine().connect() as c:
        return {
            table.name: sorted(map(str, c.execute(table.select()).all()))
            for table in SQLModel.metadata.sorted_tables if table.name not in skip
        }


# ---------------------------------------------------------- what is refused


def test_without_one_of_its_properties_a_write_is_refused(app, writer):
    ids_of, routes = writer.demo(), _write_routes(app)
    before, tried = _data(), 0
    for (method, path), write in tw.WRITES.items():
        ids = ids_of(tuple(p.name for p in routes[method, path].dependant.path_params))
        cases = [({}, n) for n in write.needs]
        cases += [(_body(where, "x"), n) for where, known in _fields(write.fields) for n in known.needs]
        for body, need in cases:
            writer(limits(less=[need]))
            r = writer.call(method, path, body if write.fields else None, **ids)
            assert _code(r) == (403, "limited_token_write"), (method, path, body, need, r.text)
            assert need in r.json()["params"]["needs"].split(", "), (method, path, body, need)
            tried += 1
        assert _data() == before, (method, path)
    assert tried > 300


def test_a_write_of_nothing_takes_a_property_of_the_route():
    """No field, no need: still not for a token that writes none of them. One
    that writes any goes on as before."""
    from api_errors import ApiError

    bare = [(key, write) for key, write in tw.WRITES.items() if not write.needs]
    assert len(bare) > 10
    for (method, path), write in bare:
        its_own = {n for _, known in _fields(write.fields) for n in known.needs}
        others = t.Limits(AREAS, frozenset(t.PROPERTIES), write=WRITABLE - its_own)
        with pytest.raises(ApiError) as refused:
            tw.check_write(method, path, (), {}, {}, others)
        assert refused.value.code == "limited_token_route", (method, path)
        for one in its_own & WRITABLE:
            tw.check_write(method, path, (), {}, {}, t.Limits(AREAS, frozenset(t.PROPERTIES), write=frozenset({one})))


def test_what_is_not_in_the_table_is_refused(app, writer):
    ids_of, routes = writer.demo(), _write_routes(app)
    writer(limits())
    before = _data()
    for method, path in sorted(CLOSED):
        r = writer.call(method, path, {}, **ids_of(tuple(p.name for p in routes[method, path].dependant.path_params)))
        assert r.status_code == 403, (method, path, r.text)
    ids = ids_of(("host_id",))
    r = writer.call("PUT", "/api/hosts/{host_id}", {"role": "server", "a_field_of_tomorrow": 1}, **ids)
    assert _code(r) == (403, "limited_token_write") and r.json()["params"]["needs"] == "a_field_of_tomorrow"
    r = writer.call("PUT", "/api/hosts/{host_id}", {"role": "server"}, params={"force": 1}, **ids)
    assert _code(r) == (403, "limited_token_route")
    assert _data() == before


def test_a_body_that_is_not_an_object_changes_nothing(app, writer):
    ids_of, routes = writer.demo(), _write_routes(app)
    # Only what each route always needs: nothing in the body is allowed.
    needs = {n for write in tw.WRITES.values() for n in write.needs if ":" not in n}
    writer(t.Limits(AREAS, frozenset(t.PROPERTIES), frozenset(), frozenset(needs), AREAS, AREAS))
    before = _data()
    cases = [(c, "application/json") for c in (b"[]", b'"x"', b"null", b"", b'{"hostname"', b"\xff")]
    cases += [(b'{"name": "x"}', kind) for kind in ("text/plain", None)]
    for (method, path), write in tw.WRITES.items():
        ids = ids_of(tuple(p.name for p in routes[method, path].dependant.path_params))
        for content, kind in cases if write.fields else ():
            r = writer.raw.request(
                method, path.format(**ids), content=content,
                headers={"Authorization": f"Bearer {writer.token}", **({"Content-Type": kind} if kind else {})},
            )
            assert r.status_code in (400, 403, 422), (method, path, content, r.status_code, r.text)
    assert _data() == before


@pytest.mark.parametrize("value, public", [
    ("198.51.100.7", True), ("198.51.100.0/24", True), ("2001:db8::7", True),
    ("10.20.0.7", False), ("fd00::7", False), ("", False), (None, False),
    # The route refuses it; until then it isn't known to be private.
    ("nonsense", True),
])
def test_a_public_address_is_one_wherever_it_is_typed(value, public):
    from api_errors import ApiError

    without = limits(less=[tw.PUBLIC_ADDRESSES])
    tried = 0
    for (method, path), write in tw.WRITES.items():
        for where, known in _fields(write.fields):
            if known.address:
                needs = []
                try:
                    tw.check_write(method, path, (), {}, _body(where, value), without)
                except ApiError as e:
                    needs = e.params.get("needs", "").split(", ")
                assert (tw.PUBLIC_ADDRESSES in needs) == public, (method, path, where)
                tried += 1
    assert tried > 20


# --------------------------------------------- what a withheld value survives


def test_an_answer_sent_back_empties_nothing(app, writer):
    """For every field that is read and written under the same name: read
    without its property, sent back as it came."""
    ids_of, routes = writer.demo(), _write_routes(app)
    before, tried = _data(), 0
    for (method, path), write in tw.WRITES.items():
        if method != "PUT" or path not in t.ROUTES:
            continue
        ids = ids_of(tuple(p.name for p in routes[method, path].dependant.path_params))
        for name, known in write.fields.items():
            if not known.needs or ":" in known.needs[0]:
                continue
            prop = known.needs[0]
            for alias in ([], [prop]) if prop in t.ALIASES else ([],):
                writer(limits(show=t.PROPERTIES.keys() - {prop}, alias=alias))
                answer = writer.call("GET", path, **ids).json()
                if name not in answer:
                    continue
                r = writer.call(method, path, {**({"revision": answer["revision"]} if "revision" in answer else {}),
                                               name: answer[name]}, **ids)
                assert r.status_code == 422, (path, name, answer[name], r.text)
                assert r.json()["code"] == ("limited_token_own_alias" if alias else "limited_token_empties"), r.text
                tried += 1
    assert _data() == before and tried > 60


def test_a_write_only_property_is_replaced_never_emptied(writer):
    ids = writer.demo()(("wifi_id",))
    writer(limits(show=("wifis.ssid", "wifis.security")))
    with Session(_engine()) as s:
        s.get(m.Wifi, UUID(ids["wifi_id"])).security = "WPA2"
        s.commit()
    for empty in (None, "", "  "):
        r = writer.call("PUT", "/api/wifis/{wifi_id}", {"password": empty}, **ids)
        assert _code(r) == (422, "limited_token_empties"), r.text
    r = writer.call("PUT", "/api/wifis/{wifi_id}", {"password": "a-new-long-password"}, **ids)
    assert r.status_code == 200 and "a-new-long-password" not in r.text
    assert "password" in r.json()["_withheld"]
    with Session(_engine()) as s:
        assert s.get(m.Wifi, UUID(ids["wifi_id"])).password == "a-new-long-password"


def test_vlans_that_are_not_read_are_only_replaced(writer):
    """#632: taking some off a port empties it as much as null does, and
    adding some fails or not by what it has: too long a text would tell."""
    ids = writer.demo()(("appliance_id", "port_id"))
    with Session(_engine()) as s:
        s.get(m.AppliancePort, UUID(ids["port_id"])).tagged_vlans = "10,20"
        s.commit()
    path, before = "/api/appliances/{appliance_id}/ports-vlans", _data()
    writer(limits(show=t.PROPERTIES.keys() - {"ports.tagged_vlans"}))
    for body in ({"add_tagged": "777"}, {"remove_tagged": "20"}, {"remove_tagged": "1-4094"}, {"tagged_vlans": None}, {"tagged_vlans": ""}):
        r = writer.call("PUT", path, {"port_ids": [ids["port_id"]], **body}, appliance_id=ids["appliance_id"])
        assert r.status_code in (403, 422) and r.json()["code"].startswith("limited_token_"), (body, r.text)
    assert _data() == before
    r = writer.call("PUT", path, {"port_ids": [ids["port_id"]], "tagged_vlans": "777"}, appliance_id=ids["appliance_id"])
    assert r.status_code == 200 and '"777"' not in r.text and ",777" not in r.text


def test_a_public_address_that_is_withheld_is_never_emptied(writer):
    """The property is read, this value of it isn't."""
    ids_of = writer.demo()
    ids = ids_of(("interface_id", "appliance_id", "vip_id", "network_id"))
    with Session(_engine()) as s:
        s.get(m.Interface, UUID(ids["interface_id"])).ip = "198.51.100.7"
        appliance = s.get(m.NetworkAppliance, UUID(ids["appliance_id"]))
        appliance.management_ip = "198.51.100.8"
        network = s.get(m.Network, UUID(ids["network_id"]))
        network.gateway = "198.51.100.1"
        s.add(m.ApplianceAddress(appliance_id=appliance.id, network_id=network.id, ip="198.51.100.9"))
        s.commit()
    before = _data()
    cases = [
        ("/api/interfaces/{interface_id}", {"ip": None}), ("/api/appliances/{appliance_id}", {"management_ip": None}),
        ("/api/appliances/{appliance_id}", {"addresses": []}),
        # A list that leaves it out drops it too.
        ("/api/appliances/{appliance_id}", {"addresses": [{"network_id": ids["network_id"], "ip": "10.99.0.9"}]}),
        # So does one that has it, or the answer would tell what it is.
        ("/api/appliances/{appliance_id}", {"addresses": [{"network_id": ids["network_id"], "ip": "198.51.100.9"}]}),
        ("/api/networks/{network_id}", {"gateway": None}),
    ]
    writer(limits(show=t.PROPERTIES.keys() - {tw.PUBLIC_ADDRESSES}))
    for path, body in cases:
        r = writer.call("PUT", path, body, **ids)
        assert _code(r) == (422, "limited_token_empties"), (path, body, r.text)
    r = writer.call("PUT", "/api/networks/{network_id}", {"gateway": None}, network_id=str(uuid4()))
    assert r.status_code == 404
    assert _data() == before
    # A private one it is shown can go.
    with Session(_engine()) as s:
        s.get(m.Network, UUID(ids["network_id"])).gateway = None
        s.commit()
    assert writer.call("PUT", "/api/networks/{network_id}", {"gateway": None}, **ids).status_code == 200


def test_a_public_management_address_is_not_recorded_as_a_gateway_without_the_right(writer):
    """The body doesn't name it: the stored one is copied."""
    ids = writer.demo()(("appliance_id",))
    with Session(_engine()) as s:
        s.get(m.NetworkAppliance, UUID(ids["appliance_id"])).management_ip = "198.51.100.8"
        s.commit()
    before = _data()
    path, body = "/api/appliances/{appliance_id}", {"management_record_as_gateway": True}
    for reach in (limits(less=[tw.PUBLIC_ADDRESSES]), limits(show=t.PROPERTIES.keys() - {tw.PUBLIC_ADDRESSES},
                                                             less=[tw.PUBLIC_ADDRESSES])):
        writer(reach)
        r = writer.call("PUT", path, body, **ids)
        assert _code(r) == (403, "limited_token_write"), r.text
        assert r.json()["params"]["needs"] == tw.PUBLIC_ADDRESSES
    assert _data() == before


def test_a_stored_value_is_not_copied_where_it_can_be_read(writer):
    """The management address as the gateway, a network's subnet in a route."""
    ids_of = writer.demo()
    ids = {**ids_of(("appliance_id", "site_id")), **ids_of(("overlay_id", "route_id"))}
    before = _data()
    for hidden, method, path, body in [
        ("appliances.management_ip", "PUT", "/api/appliances/{appliance_id}", {"management_record_as_gateway": True}),
        ("networks.subnet", "PUT", "/api/overlays/{overlay_id}/routes/{route_id}", {"subnet": "10.99.0.0/24"}),
        ("networks.subnet", "PUT", "/api/overlays/{overlay_id}/routes/{route_id}", {"network_id": str(uuid4())}),
        ("networks.subnet", "PUT", "/api/overlays/{overlay_id}/sites/{site_id}",
         {"routers": [], "entries": [{"name": "x", "subnet": "10.99.0.0/24"}]}),
    ]:
        writer(limits(show=t.PROPERTIES.keys() - {hidden}))
        r = writer.call(method, path, body, **ids)
        assert _code(r) == (403, "limited_token_needs") and hidden in r.json()["params"]["needs"], (path, r.text)
    assert _data() == before


@pytest.mark.parametrize("path, field, also", [
    ("/api/appliances/{appliance_id}", "virtual",
     "ports.speed ports.media ports.poe ports.poe_standard ports.poe_needed ports.mac"
     " ports.untagged_vlan ports.tagged_vlans interfaces.bridged_to_interface_id appliances.panel_layout appliances.parent_host_ids"),
    ("/api/appliances/{appliance_id}", "parent_host_ids", "interfaces.bridged_to_interface_id"),
    ("/api/hosts/{host_id}", "parent_host_ids", "hosts.parent_host_id interfaces.bridged_to_interface_id"),
    ("/api/hosts/{host_id}", "parent_host_id", "hosts.parent_host_ids interfaces.bridged_to_interface_id"),
    ("/api/hosts/{host_id}", "kind",
     "hosts.parent_host_id hosts.parent_host_ids interfaces.bridged_to_interface_id"),
    ("/api/hosts/{host_id}", "cluster_id",
     "hosts.parent_host_id hosts.parent_host_ids appliances.parent_host_ids interfaces.bridged_to_interface_id"),
    ("/api/clusters/{cluster_id}", "host_ids",
     "hosts.parent_host_id hosts.parent_host_ids appliances.parent_host_ids interfaces.bridged_to_interface_id"),
])
def test_what_a_write_also_drops_is_needed_too(path, field, also):
    assert set(also.split()) <= set(tw.WRITES["PUT", path].fields[field].needs)


def test_a_line_is_set_whole(writer):
    """What is left out of it would be emptied unseen."""
    ids_of = writer.demo()
    with Session(_engine()) as s:
        port = s.exec(select(m.AppliancePort).join(m.Uplink, m.Uplink.port_id == m.AppliancePort.id)
                      .where(m.Uplink.carrier.is_not(None))).first()
        ids = {"appliance_id": str(port.appliance_id), "port_id": str(port.id)}
    before = _data()
    path = "/api/appliances/{appliance_id}/ports/{port_id}/uplink"
    writer(limits(less=["lines.carrier"]))
    r = writer.call("PUT", path, {"kind": "fiber"}, **ids)
    assert _code(r) == (403, "limited_token_write") and r.json()["params"]["needs"] == "lines.carrier"
    writer(limits(show=t.PROPERTIES.keys() - {"lines.carrier"}))
    r = writer.call("PUT", path, {"kind": "fiber"}, **ids)
    assert _code(r) == (422, "limited_token_empties"), r.text
    assert _data() == before


# ------------------------------------------------- what a write leaves out


APPLIANCE = "/api/appliances/{appliance_id}"


@pytest.fixture
def cloud(writer, user_client):
    return add_cloud(user_client, writer.headers)


@pytest.mark.parametrize("kind, field, short, whole, hidden", [
    ("vnet", "ranges", ["10.180.0.0/16"], ["10.182.0.0/16", "10.181.0.0/16", "10.180.0.0/16"], ["appliances.ranges"]),
    ("natgw", "public_addresses", ["192.0.2.10"], ["192.0.2.12", "192.0.2.11", "192.0.2.10"],
     [tw.PUBLIC_ADDRESSES, "lines.appliance_id"]),
    ("natgw", "way_out_network_ids", ["dmz"], ["dmz", "app"], ["networks.way_out_id"]),
    ("vnet", "subnet_ids", ["dmz"], ["dmz", "app"], ["networks.cloud_network_id"]),
])
def test_a_list_of_a_component_never_drops_what_is_hidden(writer, cloud, kind, field, short, whole, hidden):
    ids = {"appliance_id": cloud[kind]}
    if field in ("way_out_network_ids", "subnet_ids"):
        short, whole = ([cloud[n] for n in names] for names in (short, whole))
    before = _data()
    for prop in hidden:
        writer(limits(show=t.PROPERTIES.keys() - {prop}))
        # With all that is there or without: the answer would tell what it is.
        for sent in ([], short, whole):
            r = writer.call("PUT", APPLIANCE, {field: sent}, **ids)
            assert _code(r) == (422, "limited_token_empties"), (prop, sent, r.text)
            assert r.json()["params"] == {"name": field}
    assert _data() == before
    writer(limits())
    r = writer.call("PUT", APPLIANCE, {field: short}, **ids)
    assert r.status_code == 200 and r.json()[field] == short, r.text


def test_a_public_range_needs_public_addresses(writer, cloud):
    ids = {"appliance_id": cloud["vnet"]}
    with Session(_engine()) as s:
        s.get(m.NetworkAppliance, UUID(cloud["vnet"])).ranges = ["10.180.0.0/16", "192.0.2.0/24"]
        s.commit()
    writer(limits(show=t.PROPERTIES.keys() - {tw.PUBLIC_ADDRESSES}))
    for sent in (["10.180.0.0/16"], ["10.180.0.0/16", "192.0.2.0/24"]):
        r = writer.call("PUT", APPLIANCE, {"ranges": sent}, **ids)
        assert _code(r) == (422, "limited_token_empties"), r.text


@pytest.mark.parametrize("network, body", [
    ("app", {"way_out_id": None}), ("app", {"way_out_id": None, "no_way_out": True}),
    ("closed", {"no_way_out": False}), ("closed", {"no_way_out": False, "way_out_id": "igw"}),
    # Not said to be there or not: the answer is the same.
    ("app", {"no_way_out": False}),
    # As the route reads a flag.
    *(("closed", {"no_way_out": off}) for off in (0, "0", "false", "off", "no", "F")),
])
def test_a_way_out_that_is_hidden_is_never_dropped(writer, cloud, network, body):
    if body.get("way_out_id"):
        body = {**body, "way_out_id": cloud[body["way_out_id"]]}
    path, ids, before = "/api/networks/{network_id}", {"network_id": cloud[network]}, _data()
    writer(limits(show=t.PROPERTIES.keys() - {"networks.way_out_id"}))
    r = writer.call("PUT", path, body, **ids)
    assert _code(r) == (422, "limited_token_empties"), r.text
    assert _data() == before
    writer(limits())
    r = writer.call("PUT", path, body, **ids)
    said = {k: False if k == "no_way_out" and v is not True else v for k, v in body.items()}
    assert r.status_code == 200 and {k: r.json()[k] for k in body} == said, r.text


def test_a_hidden_holder_keeps_its_public_address(writer, cloud, user_client):
    """The interface a public address is moved to takes it from the component
    that has it, and the other way round."""
    host = user_client.post("/api/hosts", json={"hostname": "vps-x"}, headers=writer.headers).json()["id"]
    nic = user_client.post("/api/interfaces", headers=writer.headers, json={
        "host_id": host, "network_id": cloud["app"], "ip": "10.180.1.9", "public_addresses": ["192.0.2.40"],
    }).json()["id"]
    path = "/api/public-addresses/{address_id}"
    with Session(_engine()) as s:
        at = {a.address: str(a.id) for a in s.exec(select(m.PublicAddress)).all()}
    before = _data()
    for address, body, prop in (
        ("192.0.2.10", {"interface_id": nic}, "lines.appliance_id"),
        ("192.0.2.40", {"appliance_id": cloud["lb"]}, "lines.interface_id"),
    ):
        for chosen in (limits(show=t.PROPERTIES.keys() - {prop}), limits(less=[prop])):
            writer(chosen)
            r = writer.call("PUT", path, body, address_id=at[address])
            assert _code(r) == (422, "limited_token_empties"), (body, r.text)
            assert r.json()["params"] == {"name": next(iter(body))}
        assert _data() == before
    writer(limits())
    for address, body in (("192.0.2.10", {"interface_id": nic}), ("192.0.2.40", {"appliance_id": cloud["lb"]})):
        r = writer.call("PUT", path, body, address_id=at[address])
        assert r.status_code == 200 and r.json().items() >= body.items(), r.text


def test_a_public_address_moved_leaves_a_holder_the_token_sees_and_writes(writer, holders):
    """Between a machine and a router's port as well."""
    path, port_id = "/api/public-addresses/{address_id}", holders["port"][1]["port_id"]
    with Session(_engine()) as s:
        row = s.exec(select(m.PublicAddress).where(m.PublicAddress.address == HAS["interface"][0])).one()
        address_id, nic = str(row.id), str(row.interface_id)
    at = {"interface_id": nic}
    for body, prop in (({"port_id": port_id}, "lines.interface_id"), ({"interface_id": nic}, "lines.port_id")):
        before = _data()
        for chosen in (limits(show=t.PROPERTIES.keys() - {prop}), limits(less=[prop])):
            writer(chosen)
            r = writer.call("PUT", path, body, address_id=address_id)
            assert _code(r) == (422, "limited_token_empties"), (at, body, r.text)
        assert _data() == before
        writer(limits())
        r = writer.call("PUT", path, body, address_id=address_id)
        assert r.status_code == 200 and r.json().items() >= body.items(), r.text
        at = body


@pytest.mark.parametrize("holder, prop", [
    ("interface_id", "lines.interface_id"), ("vip_id", "lines.interface_id"),
    ("port_id", "lines.port_id"), ("appliance_id", "lines.appliance_id"),
])
def test_a_public_address_never_leaves_a_hidden_holder_of_the_same_kind(writer, holders, user_client, holder, prop):
    """Nor is the one that has it told from another."""
    ids = {k: v for _, own, _ in holders.values() for k, v in own.items()}
    if holder in ("port_id", "appliance_id"):  # two without a line
        ids["port_id"] = _made(user_client, writer, "POST", f"appliances/{ids['appliance_id']}/ports", number=2)
    with Session(_engine()) as s:
        row = s.exec(select(m.PublicAddress).where(m.PublicAddress.address == HAS["interface"][0])).one()
        address_id = str(row.id)
        row.interface_id = None
        setattr(row, holder, UUID(ids[holder]))
        s.add(row)
        s.commit()
    model = {"interface_id": m.Interface, "vip_id": m.Vip, "port_id": m.AppliancePort,
             "appliance_id": m.NetworkAppliance}[holder]
    with Session(_engine()) as s:
        kind = s.get(model, UUID(ids[holder]))
        copy = {c: getattr(kind, c) for c in model.model_fields if c not in ("id", "ip", "mac")}
        copy |= {"number": 9, "printed_number": 9} if holder == "port_id" else {}
        copy |= {"name": "rt-b"} if holder == "appliance_id" else {}
        copy |= {"hostname": "vip-b", "ip": "10.20.0.21"} if holder == "vip_id" else {}
        copy |= {"addressing": "none"} if holder == "interface_id" else {}
        twin = model(**copy)
        s.add(twin)
        s.commit()
        other = str(twin.id)
    before = _data()
    for less in ([], [prop]):
        writer(limits(show=t.PROPERTIES.keys() - {prop}, less=less))
        for to in (ids[holder], other):
            r = writer.call("PUT", "/api/public-addresses/{address_id}", {holder: to}, address_id=address_id)
            assert _code(r) == ((403, "limited_token_write") if less else (422, "limited_token_empties")), r.text
    assert _data() == before


def test_a_token_from_before_reads_and_writes_none_of_it(writer, cloud):
    """What it was given doesn't name the new properties."""
    new = {"appliances.ranges", "appliances.cloud_network_id", "networks.way_out_id", "lines.appliance_id"}
    writer(limits(show=t.PROPERTIES.keys() - new, less=new))
    for body in ({"ranges": ["10.182.0.0/16"]}, {"cloud_network_id": cloud["vnet"]},
                 {"public_addresses": ["192.0.2.10"]}, {"way_out_network_ids": [cloud["app"]]}):
        r = writer.call("PUT", APPLIANCE, body, appliance_id=cloud["natgw"])
        assert _code(r) == (403, "limited_token_write"), r.text
    r = writer.call("GET", APPLIANCE, appliance_id=cloud["natgw"])
    assert {"ranges", "cloud_network_id", "public_addresses", "way_out_network_ids"} <= set(r.json()["_withheld"])
    r = writer.call("PUT", APPLIANCE, {"description": "still its own"}, appliance_id=cloud["natgw"])
    assert r.status_code == 200, r.text
    r = writer.call("GET", "/api/networks/{network_id}", network_id=cloud["app"])
    assert {"way_out_id", "no_way_out"} <= set(r.json()["_withheld"])


def _made(client, writer, method, path, **body):
    r = client.request(method, f"/api/{path}", json=body, headers=writer.headers)
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


PIXEL = ("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhf"
         "DwAChwGA60e6kgAAAABJRU5ErkJggg==")
LOOK = {"icon_emoji": "🏠", "image_base64": PIXEL}


@pytest.mark.parametrize("field, other", [("icon_emoji", "image_base64"), ("image_base64", "icon_emoji")])
def test_a_site_keeps_a_look_the_token_does_not_read_and_write(writer, user_client, field, other):
    """The icon and the photo replace each other: it takes both to be written."""
    path = "/api/sites/{site_id}"
    has = _made(user_client, writer, "POST", "sites", name="site-a", **{other: LOOK[other]})
    bare = _made(user_client, writer, "POST", "sites", name="site-b")
    before = _data()
    hidden, unwritten = {f"sites.{other}"}, [f"sites.{other}"]
    for hide, less in ((hidden, []), (hidden, unwritten), (set(), unwritten)):
        writer(limits(show=t.PROPERTIES.keys() - hide, less=less))
        r = writer.call("PUT", path, {field: LOOK[field]}, site_id=has)
        assert _code(r) == (422, "limited_token_empties") and r.json()["params"] == {"name": other}, r.text
        assert _data() == before
    # Nothing to lose: a site without the other, a save that isn't about it.
    for site_id, body in ((bare, {field: LOOK[field]}), (has, {"description": "a note"}), (has, {field: None})):
        r = writer.call("PUT", path, body, site_id=site_id)
        assert r.status_code == 200, r.text
    for reach in (limits(), None):
        writer(reach)
        r = writer.call("PUT", path, {field: LOOK[field]}, site_id=has)
        assert r.status_code == 200 and r.json()[other] is None, r.text
        r = writer.call("PUT", path, {other: LOOK[other]}, site_id=has)
        assert r.status_code == 200, r.text


@pytest.fixture
def holders(writer, user_client):
    """Who has a list of public addresses, two each: (path, ids, body)."""
    def new(method, path, **body):
        return _made(user_client, writer, method, path, **body)

    site = new("POST", "sites", name="site-a")
    lan = new("POST", "networks", subnet="10.20.0.0/24", site_id=site)
    host = new("POST", "hosts", hostname="srv-a")
    router = new("POST", "appliances", kind="router", name="rt-a", site_id=site)
    wan = new("POST", f"appliances/{router}/ports", number=1, role="wan")

    def nic(ip, *addresses):
        return new("POST", "interfaces", host_id=host, network_id=lan, ip=ip, public_addresses=addresses)

    own_line = nic("10.20.0.12")
    vip = new("POST", "vips", hostname="vip-a", network_id=lan, ip="10.20.0.20",
              public_addresses=["192.0.2.3", "192.0.2.4"])
    new("PUT", f"appliances/{router}/ports/{wan}/uplink", kind="fiber", public_addresses=["192.0.2.5", "192.0.2.6"])
    new("PUT", f"interfaces/{own_line}/uplink", kind="fiber", public_addresses=["192.0.2.7", "192.0.2.8"])
    return {
        "interface": ("/api/interfaces/{interface_id}", {"interface_id": nic("10.20.0.11", "192.0.2.1", "192.0.2.2")}, {}),
        "vip": ("/api/vips/{vip_id}", {"vip_id": vip}, {}),
        "port": ("/api/appliances/{appliance_id}/ports/{port_id}/uplink", {"appliance_id": router, "port_id": wan},
                 {"kind": "fiber"}),
        "host line": ("/api/interfaces/{interface_id}/uplink", {"interface_id": own_line}, {"kind": "fiber"}),
    }


HAS = {"interface": ["192.0.2.1", "192.0.2.2"], "vip": ["192.0.2.3", "192.0.2.4"],
       "port": ["192.0.2.5", "192.0.2.6"], "host line": ["192.0.2.7", "192.0.2.8"]}
LINES = ("port", "host line")
UNREAD = limits(show=t.PROPERTIES.keys() - {tw.PUBLIC_ADDRESSES})


@pytest.mark.parametrize("who, hidden", [
    *((who, tw.PUBLIC_ADDRESSES) for who in HAS), ("interface", "lines.interface_id"), ("vip", "lines.interface_id"),
])
def test_a_list_of_public_addresses_never_drops_what_is_hidden(writer, holders, who, hidden):
    (path, ids, body), has = holders[who], HAS[who]
    before = _data()
    writer(limits(show=t.PROPERTIES.keys() - {hidden}))
    # With all that is there or without: the answer would tell what it is.
    for sent in ([], has[:1], ["192.0.2.50"], has, [*has, "192.0.2.50"]):
        r = writer.call("PUT", path, {**body, "public_addresses": sent}, **ids)
        assert _code(r) == (422, "limited_token_empties"), (sent, r.text)
        assert r.json()["params"] == {"name": "public_addresses"}
    assert _data() == before
    # What isn't sent stays.
    r = writer.call("PUT", path, body, **ids)
    assert r.status_code == 200 and "public_addresses" in r.json()["_withheld"], r.text
    assert _data()["public_address"] == before["public_address"]
    # Who reads it replaces it, limited or not.
    for reach, sent in ((limits(), has[:1]), (None, has[1:])):
        writer(reach)
        r = writer.call("PUT", path, {**body, "public_addresses": sent}, **ids)
        assert r.status_code == 200 and r.json()["public_addresses"] == sent, r.text


@pytest.mark.parametrize("who", LINES)
def test_the_single_public_address_of_a_line_never_replaces_a_hidden_one(writer, holders, user_client, who):
    path, ids, body = holders[who]
    kept = HAS[who][0]
    r = user_client.put(path.format(**ids), json={**body, "public_addresses": [kept]}, headers=writer.headers)
    assert r.status_code == 200, r.text
    before = _data()
    writer(UNREAD)
    for sent in ("192.0.2.50", kept):
        r = writer.call("PUT", path, {**body, "public_address": sent}, **ids)
        assert _code(r) == (422, "limited_token_empties") and r.json()["params"] == {"name": "public_address"}, r.text
    assert _data() == before
    for reach, sent in ((limits(), "192.0.2.50"), (None, "192.0.2.51")):
        writer(reach)
        r = writer.call("PUT", path, {**body, "public_address": sent}, **ids)
        assert r.status_code == 200 and r.json()["public_addresses"] == [sent], r.text


def test_the_public_subnet_of_a_site_never_replaces_a_hidden_one(writer, user_client):
    path = "/api/sites/{site_id}"
    site = _made(user_client, writer, "POST", "sites", name="site-a", public_subnet="192.0.2.0/29")
    before = _data()
    writer(UNREAD)
    for sent in ("192.0.2.64/29", "192.0.2.0/29"):
        r = writer.call("PUT", path, {"public_subnet": sent}, site_id=site)
        assert _code(r) == (422, "limited_token_empties") and r.json()["params"] == {"name": "public_subnet"}, r.text
    assert _data() == before
    writer(limits())
    r = writer.call("PUT", path, {"public_subnet": "192.0.2.64/29"}, site_id=site)
    assert r.status_code == 200 and r.json()["public_addresses"] == ["192.0.2.64/29"], r.text


@pytest.mark.parametrize("who", LINES)
def test_a_line_is_not_removed_with_hidden_addresses(writer, holders, who):
    """They go with it, unless the request keeps them at the site."""
    path, ids, body = holders[who]
    before = _data()
    writer(UNREAD)
    for params in (None, {"keep_addresses": "false"}):
        r = writer.call("DELETE", path, params=params, **ids)
        assert _code(r) == (422, "limited_token_empties") and r.json()["params"] == {"name": "public_addresses"}, r.text
    if who == "port":
        r = writer.call("PUT", path.removesuffix("/uplink"), {"role": "lan", "remove_uplink": True}, **ids)
        assert _code(r) == (422, "limited_token_empties") and r.json()["params"] == {"name": "public_addresses"}, r.text
    assert _data() == before
    assert writer.call("DELETE", path, params={"keep_addresses": "true"}, **ids).status_code == 200
    with Session(_engine()) as s:
        assert set(HAS[who]) <= set(s.exec(select(m.PublicAddress.address)).all())
    # A line with none, and any line for who reads them.
    assert writer.call("PUT", path, body, **ids).status_code == 200
    assert writer.call("DELETE", path, **ids).status_code == 200
    assert _code(writer.call("DELETE", path, **ids)) == (404, "uplink_not_found")
    for reach in (limits(), None):
        writer(reach)
        r = writer.call("PUT", path, {**body, "public_addresses": ["192.0.2.60"]}, **ids)
        assert r.status_code == 200, r.text
        assert writer.call("DELETE", path, **ids).status_code == 200


# ------------------------------------------------------ every kind of write


def _story(do) -> None:
    """Makes, changes and deletes every kind of record: each route of the
    table at least once. `do(method, path, body, **ids)` answers the new id."""
    A, P = "/api/appliances/{appliance_id}", "/api/appliances/{appliance_id}/ports"
    O, I = "/api/overlays/{overlay_id}", "/api/interfaces/{interface_id}"

    site = do("POST", "/api/sites", {"name": "zz-site", "description": "zz-note", "latitude": 52.5, "longitude": 5.5})
    far = do("POST", "/api/sites", {"name": "zz-far"})
    do("PUT", "/api/sites/{site_id}", {"color": "lime", "public_subnet": "203.0.113.0/29"}, site_id=site)
    wifi = do("POST", "/api/wifis", {"ssid": "zz-wifi", "security": "WPA3", "password": "zz-long-password"})
    do("PUT", "/api/wifis/{wifi_id}", {"password": "zz-other-password"}, wifi_id=wifi)
    lan = do("POST", "/api/networks", {
        "subnet": "10.77.0.0/24", "gateway": "10.77.0.1", "vlan": 77, "site_id": site, "wifi_ids": [wifi],
    })
    away = do("POST", "/api/networks", {"subnet": "10.78.0.0/24", "site_id": far})
    do("PUT", "/api/networks/{network_id}", {"description": "zz-lan"}, network_id=lan)
    do("POST", "/api/sites/{site_id}/agent/scan", {
        "subnet": "10.77.0.0/24", "method": "arp", "answers": [{"ip": "10.77.0.9", "macs": [{"mac": "00:00:5E:00:53:09"}]}],
    }, site_id=site)
    phone = do("POST", "/api/networks/{network_id}/scan-ignores", {
        "mac": "00:00:5E:00:53:09", "note": "zz-phone",
    }, network_id=lan)
    do("DELETE", "/api/networks/{network_id}/scan-ignores/{ignore_id}", network_id=lan, ignore_id=phone)
    do("DELETE", "/api/networks/{network_id}/scan", network_id=lan)
    label = do("POST", "/api/labels", {"name": "zz-label"})
    do("PUT", "/api/labels/{label_id}", {"name": "zz-label-2"}, label_id=label)
    cluster = do("POST", "/api/clusters", {"name": "zz-cluster"})

    node = do("POST", "/api/hosts", {"hostname": "zz-node", "kind": "physical", "label_ids": [label]})
    vm = do("POST", "/api/hosts", {"hostname": "zz-vm", "kind": "virtual", "parent_host_ids": [node]})
    peer = do("POST", "/api/hosts", {"hostname": "zz-peer", "kind": "physical"})
    do("PUT", "/api/hosts/{host_id}", {"role": "server", "description": "zz-host"}, host_id=node)
    do("PUT", "/api/clusters/{cluster_id}", {"host_ids": [node]}, cluster_id=cluster)

    def nic(host, name, **more):
        return do("POST", "/api/interfaces", {"host_id": host, "name": name, **more})

    eth = [nic(node, f"zz-eth{i}", mac=f"02:00:5e:77:00:0{i}") for i in range(4)]
    bridge = nic(node, "zz-br0", network_id=lan, ip="10.77.0.10")
    vnic = nic(vm, "zz-vnic", network_id=lan, ip="10.77.0.11")
    far_end = nic(peer, "zz-peer0")
    do("PUT", "/api/hosts/{host_id}/interfaces/order", {"interface_ids": [bridge, *eth]}, host_id=node)
    do("PUT", I, {"bridged_to_interface_id": eth[0]}, interface_id=bridge)
    do("POST", "/api/interfaces/{vm_interface_id}/bridge", {"bridge_interface_id": bridge}, vm_interface_id=vnic)
    do("DELETE", "/api/interfaces/{vm_interface_id}/bridge/{bridge_interface_id}",
       vm_interface_id=vnic, bridge_interface_id=bridge)
    do("POST", f"{I}/link", {"peer_interface_id": far_end}, interface_id=eth[0])
    do("DELETE", f"{I}/link", interface_id=eth[0])
    line = {"role": "primary", "carrier": "zz-carrier", "download_mbps": 777, "upload_mbps": 77}
    do("PUT", f"{I}/uplink", {"kind": "fiber", **line}, interface_id=eth[1])

    router = do("POST", "/api/appliances", {
        "kind": "router", "name": "zz-gw", "site_id": site, "management_ip": "10.77.0.1",
        "management_network_id": lan, "port_count": 4, "port_defaults": {"speed": "1G", "media": "RJ45"},
        "addresses": [{"ip": "10.78.0.1", "network_id": away, "record_as_gateway": True}],
    })
    switch = do("POST", "/api/appliances", {"kind": "switch", "name": "zz-sw", "site_id": site})
    do("PUT", A, {"model": "zz-model"}, appliance_id=router)
    do("PUT", f"{A}/panel", {
        "panel_layout": {"blocks": [{"first": 1, "last": 6}]}, "port_defaults": {"speed": "1G"},
    }, appliance_id=switch)
    with Session(_engine()) as s:
        own = {n: str(i) for n, i in s.exec(
            select(m.AppliancePort.number, m.AppliancePort.id).where(m.AppliancePort.appliance_id == UUID(switch))
        )}
    do("PUT", f"{A}/ports-poe", {"port_ids": [own[1], own[2]], "poe": True, "poe_standard": "at"}, appliance_id=switch)
    do("PUT", f"{A}/ports-vlans", {"port_ids": [own[1], own[2]], "untagged_vlan": 10, "add_tagged": "777"}, appliance_id=switch)
    do("POST", f"{A}/duplicate", {"name": "zz-copy", "site_id": far}, appliance_id=switch)
    wan = do("POST", P, {"number": 9, "label": "zz-wan", "role": "wan"}, appliance_id=router)
    do("PUT", f"{P}/{{port_id}}", {"label": "zz-wan-2"}, appliance_id=router, port_id=wan)
    panel = do("POST", "/api/in-line-devices", {
        "kind": "patch_panel", "name": "zz-panel", "site_id": site, "positions": 4,
    })
    do("PUT", "/api/in-line-devices/{device_id}", {"description": "zz-rack"}, device_id=panel)
    do("POST", f"{P}/{{port_id}}/link", {
        "peer_interface_id": eth[0], "path": [{"device_id": panel, "position": 1}],
    }, appliance_id=switch, port_id=own[1])
    for path, ids in ((f"{P}/{{port_id}}", {"appliance_id": switch, "port_id": own[1]}), (I, {"interface_id": eth[0]})):
        do("PUT", f"{path}/link/path", {"path": [{"device_id": panel, "position": 2}]}, **ids)
    do("DELETE", f"{P}/{{port_id}}/link", appliance_id=switch, port_id=own[1])
    do("DELETE", "/api/in-line-devices/{device_id}", device_id=panel)
    uplink = do("PUT", f"{P}/{{port_id}}/uplink", {
        "kind": "cable", **line, "public_addresses": ["198.51.100.9"],
    }, appliance_id=router, port_id=wan)

    address = do("POST", "/api/public-addresses", {"address": "198.51.100.77", "uplink_id": uplink})
    do("PUT", "/api/public-addresses/{address_id}", {"description": "zz-public"}, address_id=address)
    do("DELETE", "/api/public-addresses/{address_id}", address_id=address)
    do("DELETE", f"{P}/{{port_id}}/uplink", params={"keep_addresses": "true"}, appliance_id=router, port_id=wan)
    do("DELETE", f"{I}/uplink", interface_id=eth[1])

    bond = do("POST", "/api/bonds", {"name": "zz-bond", "host_id": node, "member_ids": [eth[2], eth[3]]})
    other = do("POST", "/api/bonds", {"name": "zz-lag", "appliance_id": switch, "member_ids": [own[3], own[4]]})
    do("PUT", "/api/bonds/{bond_id}", {"mode": "lacp"}, bond_id=bond)
    do("POST", "/api/bonds/{bond_id}/connect", {"peer_bond_id": other}, bond_id=bond)
    do("DELETE", "/api/bonds/{bond_id}", bond_id=other)

    vip = do("POST", "/api/vips", {"hostname": "zz-vip", "ip": "10.77.0.20", "network_id": lan})
    do("PUT", "/api/vips/{vip_id}", {"ip": "10.77.0.21"}, vip_id=vip)
    kept = do("POST", "/api/reservations", {"ip": "10.77.0.30", "note": "zz-later", "network_id": lan})
    do("PUT", "/api/reservations/{reservation_id}", {"note": "zz-sooner"}, reservation_id=kept)
    page = do("POST", "/api/pages", {"title": "zz-page", "body": "zz-text"})
    with Session(_engine()) as s:
        revision = s.get(m.Page, UUID(page)).revision
    do("PUT", "/api/pages/{page_id}", {"revision": revision, "body": "zz-more"}, page_id=page)

    hub = do("POST", "/api/overlays", {"name": "zz-hub", "provider": "zz-vpn", "topology": "hub_spoke"})
    do("PUT", O, {"description": "zz-overlay"}, overlay_id=hub)
    member = do("POST", f"{O}/members", {"name": "zz-member", "is_router": True, "host_id": node}, overlay_id=hub)
    do("PUT", f"{O}/members/{{member_id}}", {"connected": True}, overlay_id=hub, member_id=member)
    route = do("POST", f"{O}/routes", {
        "subnet": "10.77.0.0/24", "name": "zz-route", "site_id": site, "router_member_id": member,
    }, overlay_id=hub)
    do("PUT", f"{O}/routes/{{route_id}}", {"metric": 200}, overlay_id=hub, route_id=route)
    do("DELETE", f"{O}/routes/{{route_id}}", overlay_id=hub, route_id=route)
    do("DELETE", f"{O}/members/{{member_id}}", overlay_id=hub, member_id=member)
    mesh = do("POST", "/api/overlays", {
        "name": "zz-mesh", "provider": "zz-vpn", "topology": "mesh", "subnet": "100.77.0.0/24",
    })
    do("PUT", f"{O}/sites/{{site_id}}", {
        "routers": [{"host_id": node, "interface": {"name": "zz-wt0", "ip": "100.77.0.5"}}],
        "entries": [{"name": "zz-entry", "subnet": "10.77.0.0/24"}],
    }, overlay_id=mesh, site_id=site)
    do("DELETE", f"{O}/sites/{{site_id}}", overlay_id=mesh, site_id=site)
    vpn = do("POST", "/api/site-vpns", {
        "site_a_id": site, "site_b_id": far, "ip_a": "10.255.7.1", "ip_b": "10.255.7.2",
    })
    do("PUT", "/api/site-vpns/{vpn_id}", {"ip_b": "10.255.7.3"}, vpn_id=vpn)

    do("DELETE", "/api/site-vpns/{vpn_id}", vpn_id=vpn)
    do("DELETE", O, overlay_id=hub)
    do("DELETE", "/api/pages/{page_id}", page_id=page)
    do("DELETE", "/api/reservations/{reservation_id}", reservation_id=kept)
    do("DELETE", "/api/vips/{vip_id}", vip_id=vip)
    do("DELETE", f"{P}/{{port_id}}", appliance_id=router, port_id=wan)
    do("DELETE", A, appliance_id=router)
    do("DELETE", I, interface_id=vnic)
    do("DELETE", "/api/hosts/{host_id}", host_id=vm)
    do("DELETE", "/api/clusters/{cluster_id}", cluster_id=cluster)
    do("DELETE", "/api/labels/{label_id}", label_id=label)
    do("DELETE", "/api/networks/{network_id}", network_id=away)
    do("DELETE", "/api/wifis/{wifi_id}", wifi_id=wifi)
    do("DELETE", "/api/sites/{site_id}", site_id=far)


def _tell(writer, chosen):
    """Runs the story; -> [(method, path, body, answer)]."""
    told = []

    def do(method, path, body=None, **ids):
        write = tw.WRITES[method, path]
        writer(chosen(write))
        r = writer.call(method, path, body, **ids)
        assert r.status_code < 300, (method, path, body, r.text)
        answer = r.json() if r.content else None
        told.append((method, path, body, answer))
        return answer.get("id") if isinstance(answer, dict) else None

    _story(do)
    assert {(method, path) for method, path, *_ in told} == tw.WRITES.keys()
    return told


def test_all_that_can_be_written_with_everything_shown(writer):
    """As without limits, but for who made it."""
    def withheld(value):
        if isinstance(value, list):
            return set().union(*map(withheld, value))
        if isinstance(value, dict):
            return set(value.get("_withheld", ())).union(*map(withheld, value.values()))
        return set()

    for method, path, _, answer in _tell(writer, lambda write: limits()):
        assert withheld(answer) <= {"created_by_token_id", "tenant_id", "updated_by", "user_id"}, (method, path, answer)


def _strings(value):
    if isinstance(value, dict):
        for v in value.values():
            yield from _strings(v)
    elif isinstance(value, list):
        for v in value:
            yield from _strings(v)
    elif isinstance(value, str):
        yield value


def test_a_token_that_only_writes_is_told_nothing(writer):
    """Not even what it has just written. The ids it needs to go on."""
    def reads_nothing(write):
        return limits(show={*write.reads, *(r for _, known in _fields(write.fields) for r in known.reads)})

    def is_id(value):
        try:
            return bool(UUID(value))
        except ValueError:
            return False

    names = {"zz-node", "zz-gw", "10.77.0", "02:00:5e", "zz-"}
    for method, path, body, answer in _tell(writer, reads_nothing):
        if (method, path) == ("PUT", "/api/appliances/{appliance_id}"):
            # Recorded as a gateway, the stored address is copied: the token
            # has to read it.
            del answer["management_ip"]
        if path.endswith("/ports-vlans"):
            # Adding and taking off are only for a token that reads them.
            for port in answer["ports"]:
                del port["tagged_vlans"]
        text = json.dumps(answer)
        for told in names | {v for v in _strings(body) if not is_id(v)}:
            assert f'"{told}' not in text, (method, path, told, answer)


def test_what_cannot_be_created_or_deleted_is_not(writer):
    ids = writer.demo()(("host_id",))
    writer(limits(less=["hosts:create", "hosts:delete"]))
    before = _data()
    r = writer.call("POST", "/api/hosts", {"hostname": "nas-02"})
    assert _code(r) == (403, "limited_token_write") and r.json()["params"]["needs"] == "hosts:create"
    r = writer.call("DELETE", "/api/hosts/{host_id}", **ids)
    assert _code(r) == (403, "limited_token_write") and r.json()["params"]["needs"] == "hosts:delete"
    assert _data() == before
    # Deleting needs nothing else.
    writer(t.Limits(frozenset({"hosts"}), delete=frozenset({"hosts"})))
    assert writer.call("DELETE", "/api/hosts/{host_id}", **ids).status_code == 200


def test_a_refused_value_is_not_told(writer):
    """A 409 may name the record in the way: only its code is left."""
    writer.demo()
    writer(limits(show=()))
    with Session(_engine()) as s:
        network = s.exec(select(m.Network).where(m.Network.subnet == "10.10.10.0/24")).one()
        body = {"hostname": "zz", "ip": "10.10.10.11", "network_id": str(network.id)}
    r = writer.call("POST", "/api/vips", body)
    assert r.status_code == 409 and "pve-01" not in r.text and r.json()["params"] == {}, r.text
