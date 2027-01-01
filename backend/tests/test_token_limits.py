"""Limited read tokens (#688): what such a token gets, and what it can't tell.

Three nets under the table of `token_limits.py`: every field a covered route
returns has a rule; every GET of a workspace's data is covered or closed here
by name; and a hidden property, changed in the database, changes no answer."""
import json
from datetime import datetime, timezone
from ipaddress import ip_network
from itertools import cycle, islice
import typing
from uuid import UUID

import pytest
from fastapi.routing import APIRoute
from pydantic import BaseModel
from sqlalchemy import null, update
from sqlmodel import Session, select

import models as m
import token_limits as t
from tests.test_authorization_matrix import DEMO, _ids_for, _me, _user
from tests.conftest import join

ALL = t.Limits(frozenset(t.AREAS), frozenset(t.PROPERTIES))

# GET routes of a workspace's data a limited token can't use at all.
CLOSED = {"/api/site-access"}  # what the app's screens ask about a person


def _engine():
    from dependencies import engine

    return engine


def without(*props: str, alias: bool = False) -> t.Limits:
    return t.Limits(ALL.areas, ALL.show - set(props), frozenset(props) if alias else frozenset())


# ------------------------------------------------------------- the table


def _models_in(annotation):
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        yield annotation
    for arg in typing.get_args(annotation):
        yield from _models_in(arg)


def _get_routes(app) -> dict[str, APIRoute]:
    return {r.path_format: r for r in app.routes if isinstance(r, APIRoute) and "GET" in r.methods}


def missing_rules(model, shape, seen: set, wrong: list) -> None:
    """Adds to `wrong` the fields of `model`, and of the records in it, that
    `shape` has no rule for."""
    if shape == "raw" or (model, shape) in seen:
        return
    seen.add((model, shape))
    rules = {**t.COMMON, **t.SHAPES.get(shape, {})}
    for field, info in model.model_fields.items():
        rule = rules.get(field)
        if rule is None:
            wrong.append(f"{model.__name__}.{field}: no rule in {shape!r}")
            continue
        shapes = [r.shape for r in (rule, *rule.options) if r.shape]
        nested = list(_models_in(info.annotation))
        if nested and not shapes and rule is not t.NEVER:
            wrong.append(f"{model.__name__}.{field}: its records have no shape in {shape!r}")
        for sub in nested:
            for s in shapes:
                missing_rules(sub, s, seen, wrong)
    wrong.extend(
        f"{shape}.{f}: {model.__name__} has no such field"
        for f in t.SHAPES.get(shape, {}) if f not in model.model_fields
    )


def test_every_field_of_every_answer_has_a_rule(app):
    """A new field can't reach a limited token before somebody decided which
    property it belongs to."""
    routes, seen, wrong = _get_routes(app), set(), []
    for path, route in t.ROUTES.items():
        if route.shape not in (None, "topology", "export"):
            for model in _models_in(routes[path].response_model):
                missing_rules(model, route.shape, seen, wrong)
    assert len(seen) > 30 and wrong == []


def test_every_read_route_is_covered_or_closed_by_name(app):
    from dependencies import get_context
    from openapi_contract import _calls

    scoped = {p for p, r in _get_routes(app).items() if get_context in _calls(r)}
    assert scoped - set(t.ROUTES) == CLOSED
    assert set(t.ROUTES) <= scoped


def test_every_query_parameter_of_a_covered_route_is_known(app):
    """A filter tells what it filters on: it needs the property."""
    routes = _get_routes(app)
    assert {p: {q.alias for q in routes[p].dependant.query_params} for p in t.ROUTES} == {
        p: set(r.filters) for p, r in t.ROUTES.items()
    }


def test_every_property_named_in_a_rule_exists():
    known = set(t.PROPERTIES) | set(t.AREAS)

    def needs(rule):
        yield from rule.needs
        for option in rule.options:
            yield from needs(option)

    used = {n for shape in t.SHAPES.values() for rule in shape.values() for n in needs(rule)}
    used |= {n for r in t.ROUTES.values() for n in (*r.needs, *sum(r.filters.values(), ()))}
    assert used <= known
    assert set(t.PROPERTIES) - used == t.WRITE_ONLY


# --------------------------------------------------- what an answer tells


def _inventory_label(s: Session):
    """A label on a host with SSH options, always the same one: ids are random, so "the first" isn't."""
    return s.exec(
        select(m.Label).join(m.HostLabel, m.HostLabel.label_id == m.Label.id)
        .join(m.Host, m.Host.id == m.HostLabel.host_id)
        .where(m.Host.ssh_options.is_not(None)).order_by(m.Label.name)
    ).first()


def add_cloud(client, headers=None) -> dict[str, str]:
    """A cloud site with each kind of component (#717), in the scope of
    `client`, and the ids of what it made."""
    def new(path, **body):
        r = client.post(f"/api/{path}", json=body, headers=headers)
        assert r.status_code == 201, r.text
        return r.json()["id"]

    ids = {"site": new("sites", name="cloud-x", cloud=True, region="eu-north-9", zone="eu-north-9b"), "office": new("sites", name="office-x")}

    def component(kind, **body):
        ids[kind] = new("appliances", kind=kind, name=f"{kind}-x", site_id=ids["site"], **body)

    component("vnet", ranges=["10.180.0.0/16", "10.181.0.0/16"])
    inside = {"cloud_network_id": ids["vnet"]}
    component("igw", **inside)
    ids["app"] = new("networks", subnet="10.180.1.0/24", site_id=ids["site"], **inside)
    ids["dmz"] = new("networks", subnet="10.180.2.0/24", site_id=ids["site"], **inside, way_out_id=ids["igw"])
    ids["closed"] = new("networks", subnet="10.180.3.0/24", site_id=ids["site"], no_way_out=True)
    component(
        "natgw", **inside, public_addresses=["192.0.2.10", "192.0.2.11"], way_out_network_ids=[ids["app"]],
        addresses=[{"network_id": ids["dmz"], "ip": "10.180.2.5"}],
    )
    component("vpngw", **inside, public_addresses=["192.0.2.20"])
    component("lb", **inside, public_addresses=["192.0.2.30"])
    ids["vpn"] = new("site-vpns", site_a_id=ids["site"], site_b_id=ids["office"], ip_a="192.0.2.20", ip_b="192.0.2.99")
    return ids


def add_public_networks(client) -> None:
    """Registered networks around a public address of each kind: an interface's,
    a VIP's, a port's, a component's, a line's own and one kept for later."""
    def get(path):
        return client.get(f"/api/{path}").json()

    def new(path, **body):
        r = client.post(f"/api/{path}", json=body)
        assert r.status_code == 201, r.text

    sites = {s["name"]: s["id"] for s in get("sites")}
    # At the site and not on its line, where it would be the router's anyway.
    router = min((a for a in get("appliances") if a["kind"] == "router" and a["site_id"] == sites["Home lab"]), key=lambda a: a["name"])
    port = min(router["ports"], key=lambda p: p["number"])
    new("public-addresses", site_id=sites["Home lab"], address="198.51.100.27", port_id=port["id"])
    for site, subnet in (("Home lab", "198.51.100.24/29"), ("Cloud EU", "203.0.113.48/28"), ("Cloud EU", "203.0.113.64/28")):
        new("networks", site_id=sites[site], subnet=subnet)


def add_scans() -> str:
    """A scan of every network, with something that differs at each kind of
    owner, and an ignored device: the id of one of the networks. By address and
    MAC only: ids are random."""
    with Session(_engine()) as s:
        own = {(i.network_id, i.ip): i.mac for i in s.exec(select(m.Interface)).all() if i.ip and i.mac}
        columns = m.Interface.mac, m.NetworkAppliance.management_mac, m.AppliancePort.mac
        known = sorted({mac for column in columns for mac in s.exec(select(column)).all() if mac})
        networks = s.exec(select(m.Network).where(m.Network.kind == "site").order_by(m.Network.subnet)).all()
        recorded = cycle(known)
        for network in networks:
            s.add(m.NetworkScan(network_id=network.id, method="arp", scanned_at=datetime.now(timezone.utc)))
            s.add(m.NetworkScanIgnore(network_id=network.id, mac="00:00:5E:00:53:09", note="Guest phone"))
            for n, ip in enumerate(islice(ip_network(network.subnet).hosts(), 60)):
                stranger = f"00:00:5E:00:53:{n:02X}"
                if n % 5 == 0:  # two devices at once
                    macs = [next(recorded), next(recorded)]
                elif n % 5 == 1:
                    macs = [own.get((network.id, str(ip)), stranger)]
                elif n % 5 == 2:
                    macs = [next(recorded)]
                elif n % 5 == 3:
                    continue
                else:
                    macs = [stranger]
                s.add(m.NetworkScanAnswer(
                    network_id=network.id, ip=str(ip), macs=[{"mac": mac, "vendor": None} for mac in macs],
                ))
        s.commit()
        return str(next(n.id for n in networks if n.subnet == "10.10.10.0/24"))


@pytest.fixture
def limited(app, user_client, make_client):
    """The demo in alice's account, and a caller with a token whose limits the
    test sets: `read(limits)` = {route: answer} of every covered route."""
    r = user_client.post("/api/import", json=json.loads(DEMO.read_text()))
    assert r.status_code == 200, r.text
    add_cloud(user_client)
    add_public_networks(user_client)
    created = user_client.post("/api/users/me/api-tokens", json={"name": "limited", "scope": "read"})
    assert created.status_code == 201, created.text
    token, token_id = created.json()["token"], UUID(created.json()["id"])
    with Session(_engine()) as s:  # what only an integration writes: no export has it
        for i, overlay in enumerate(s.exec(select(m.Overlay)).all()):
            overlay.external_source, overlay.external_id = "sync", f"vpn-{i}"
        for i, site in enumerate(s.exec(select(m.Site)).all()):
            site.current_public_ip, site.public_ip_updated_at = f"198.51.100.{200 + i}", datetime.now(timezone.utc)
        s.commit()
        label_id = _inventory_label(s).id
    scanned = add_scans()
    caller, owner = make_client(), _me(user_client)
    paths = {
        path: path.format(**_ids_for(names, owner, None))
        for path in t.ROUTES
        for names in [tuple(p.name for p in _get_routes(app)[path].dependant.path_params)]
    }
    paths["/api/networks/{network_id}/scan"] = f"/api/networks/{scanned}/scan"

    def get(path, limits, **params):
        with Session(_engine()) as s:
            row = s.get(m.UserApiToken, token_id)
            row.limits = limits.stored() if limits else None
            s.add(row)
            s.commit()
            if path.startswith("/api/inventory/"):
                params["label"] = s.get(m.Label, label_id).name
        return caller.get(paths.get(path, path), params=params, headers={"Authorization": f"Bearer {token}"})

    def read(limits):
        answers = {}
        for path in paths:
            r = get(path, limits)
            assert r.status_code in ((200, 403) if limits else (200,)), (path, r.status_code, r.text[:300])
            if r.status_code == 403:
                assert r.json()["code"] == "limited_token_needs", r.text
            answers[path] = "\n".join(
                line for line in r.text.splitlines() if not line.startswith("# Generated")
            )
            if path == "/api/export" and r.status_code == 200:
                answers[path] = json.dumps({**r.json(), "exported_at": None})
        return answers

    read.get, read.user = get, user_client
    return read


# property -> what to change in the database. `{i}` counts the rows down, so
# that a new order by name would show.
TEXT = {
    "sites.name": (m.Site, "name"), "sites.description": (m.Site, "description"),
    "networks.description": (m.Network, "description"),
    "hosts.hostname": (m.Host, "hostname"), "hosts.description": (m.Host, "description"),
    "interfaces.name": (m.Interface, "name"),
    "appliances.name": (m.NetworkAppliance, "name"),
    "appliances.description": (m.NetworkAppliance, "description"),
    "appliances.model": (m.NetworkAppliance, "model"),
    "ports.label": (m.AppliancePort, "label"),
    "lines.carrier": (m.Uplink, "carrier"), "lines.description": (m.PublicAddress, "description"),
    "wifis.ssid": (m.Wifi, "ssid"), "wifis.description": (m.Wifi, "description"),
    "wifis.password": (m.Wifi, "password"),
    "vips.hostname": (m.Vip, "hostname"), "vips.description": (m.Vip, "description"),
    "reservations.note": (m.IpReservation, "note"),
    "groups.name": (m.Label, "name"), "groups.description": (m.Label, "description"),
    "overlays.name": (m.Overlay, "name"), "overlays.description": (m.Overlay, "description"),
    "overlays.member_name": (m.OverlayMember, "name"), "overlays.route_name": (m.OverlayRoute, "name"),
    "pages.title": (m.Page, "title"), "pages.body": (m.Page, "body"),
}
OTHER = {
    "sites.latitude": (m.Site, "latitude", lambda v, i: i / 10),
    "networks.vlan": (m.Network, "vlan", lambda v, i: 3000 + i),
    "interfaces.mac": (m.Interface, "mac", lambda v, i: f"02:00:00:00:{i // 256:02x}:{i % 256:02x}"),
    "hosts.role": (m.Host, "role", lambda v, i: "server"),
    "hosts.ssh_options": (m.Host, "ssh_options", lambda v, i: f"User u{i}"),
    "appliances.management_mac": (m.NetworkAppliance, "management_mac", lambda v, i: f"02:00:00:01:00:{i:02x}"),
    "appliances.ranges": (m.NetworkAppliance, "ranges", lambda v, i: [f"10.{200 + i}.0.0/16"]),
    "lines.download_mbps": (m.Uplink, "download_mbps", lambda v, i: 7000 + i),
    "wifis.band": (m.Wifi, "band", lambda v, i: "6 Ghz"),
    "scans.ignored": (m.Network, "scan_ignores_pool", lambda v, i: True),
}
MARK = "zz-mark"
_MODELS = {
    "sites": m.Site, "networks": m.Network, "hosts": m.Host, "interfaces": m.Interface,
    "appliances": m.NetworkAppliance, "ports": m.AppliancePort, "lines": m.Uplink, "wifis": m.Wifi,
    "vips": m.Vip, "reservations": m.IpReservation, "groups": m.Label, "overlays": m.Overlay, "pages": m.Page,
}
# Every property that is a column and can be empty is emptied too: that a
# record has one is as much a secret as its value.
EMPTY = {
    f"{area}.{prop}": (model, prop, lambda v, i: null())
    for area, model in _MODELS.items()
    for prop in t.AREAS[area]
    if prop in model.__table__.columns and model.__table__.columns[prop].nullable
}
EMPTY |= {
    # Who has a public address.
    "lines.interface_id": (m.PublicAddress, "interface_id", lambda v, i: null()),
    "lines.port_id": (m.PublicAddress, "port_id", lambda v, i: null()),
    "lines.appliance_id": (m.PublicAddress, "appliance_id", lambda v, i: null()),
}


def _first_difference(path: str, old: str, new: str) -> str:
    at = next((i for i, (a, b) in enumerate(zip(old, new)) if a != b), 0)
    return f"{path}: …{old[max(0, at - 60):at + 40]}… / …{new[max(0, at - 60):at + 40]}…"


def _change(model, column, value) -> None:
    with Session(_engine()) as s:
        rows = [r for r in s.exec(select(model)).all() if getattr(r, column) is not None]
        assert rows, f"the demo has no {model.__name__}.{column}"
        rows.sort(key=lambda r: str(getattr(r, column)))
        old = list(dict.fromkeys(str(getattr(r, column)) for r in rows))  # what was equal stays equal
        for row in rows:
            values = {column: value(getattr(row, column), len(old) - old.index(str(getattr(row, column))))}
            if column in ("dhcp_start", "dhcp_end"):  # a range has both or none
                values |= dict.fromkeys(("dhcp_start", "dhcp_end"), null())
            if hasattr(row, "updated_at"):  # that a record changed is no secret, what changed is
                values["updated_at"] = row.updated_at
            s.exec(update(model).where(model.id == row.id).values(**values))
        s.commit()


# What is worked out from other properties says something about them: who shows
# how full a network is shows that its gateway counts. These are the ones, and
# they are hidden too where the test empties what they are made of.
_USED = ("networks.usage", "networks.addresses")
_PLACE = ("hosts.site_id", "lines.site_id")
MADE_OF = {
    "networks.gateway": ("networks.usage",),
    "networks.dhcp_start": ("networks.dhcp_end", "networks.usage"),
    "networks.dhcp_end": ("networks.dhcp_start", "networks.usage"),
    **dict.fromkeys(("interfaces.ip", "appliances.management_ip", "overlays.network_id"), _USED),
    "interfaces.network_id": (*_USED, *_PLACE),
    "lines.interface_id": ("networks.usage", *_PLACE), "hosts.cluster_id": _PLACE,
    **dict.fromkeys(("lines.port_id", "lines.appliance_id"), ("networks.usage",)),
}


# A row without one of these would be a broken one: a Wi-Fi's network has a
# site, a password a security type, a virtual network a range.
_NEVER_EMPTY = ("networks.site_id", "wifis.security", "appliances.ranges")
CHANGES = {
    **{prop: (*where, lambda v, i: f"{i:04d}{MARK}") for prop, where in TEXT.items()},
    **OTHER,
    **{f"{prop} emptied": c for prop, c in EMPTY.items() if prop not in _NEVER_EMPTY},
}


@pytest.mark.parametrize("change", sorted(CHANGES))
def test_a_hidden_property_changes_no_answer(limited, change):
    """Everything is shown but `prop`: change it on every record, and each
    answer is the same to the byte — no value, no order, no count tells."""
    prop, _, emptied = change.partition(" ")
    levels = [without(prop, *(MADE_OF.get(prop, ()) if emptied else ()))]
    if prop in t.ALIASES and not emptied:  # an alias says that there is a name
        levels.append(without(prop, alias=True))
    before, plain = [limited(level) for level in levels], limited(None)
    _change(*CHANGES[change])
    assert limited(None) != plain, "the change shows nowhere: this test proves nothing"
    for level, old in zip(levels, before):
        new = limited(level)
        assert [_first_difference(path, old[path], new[path]) for path in old if new[path] != old[path]] == []


def _public_network(gateway_recorded: bool) -> str:
    """A public subnet with a gateway nobody has, recorded as one of the site's
    addresses or not, and a host's interface that has another one."""
    with Session(_engine()) as s:
        site = s.exec(select(m.Site)).first()
        iface = s.exec(select(m.Interface).where(m.Interface.ip.is_not(None))).first()
        scope = {"user_id": site.user_id}
        net = m.Network(site_id=site.id, subnet="203.0.113.128/28", gateway="203.0.113.129", **scope)
        s.add(net)
        s.add(m.PublicAddress(site_id=site.id, address="203.0.113.130", interface_id=iface.id, **scope))
        if gateway_recorded:
            s.add(m.PublicAddress(site_id=site.id, address="203.0.113.129", **scope))
        s.commit()
        return str(net.id)


@pytest.mark.parametrize("gateway_recorded", [False, True])
@pytest.mark.parametrize("prop, change", [
    ("lines.interface_id", update(m.PublicAddress).values(interface_id=null())),
    ("lines.port_id", update(m.PublicAddress).values(interface_id=null())),
    ("networks.gateway", update(m.Network).values(gateway=null())),
])
def test_an_address_row_does_not_tell_what_is_hidden(limited, prop, change, gateway_recorded):
    path = f"/api/networks/{_public_network(gateway_recorded)}/addresses"
    level = without(prop)
    plain, before = limited.get(path, None), limited.get(path, level)
    assert {r["kind"] for r in plain.json()} >= {"host", "gateway"} and before.status_code == 200
    with Session(_engine()) as s:
        s.exec(change)
        s.commit()
    assert limited.get(path, None).text != plain.text
    assert limited.get(path, level).text == before.text


def _values(prop: str) -> set[str]:
    where = {
        "networks.subnet": (m.Network, "subnet"), "interfaces.ip": (m.Interface, "ip"),
        "vips.ip": (m.Vip, "ip"), "vips.mac": (m.Vip, "mac"), "reservations.ip": (m.IpReservation, "ip"),
        "appliances.management_ip": (m.NetworkAppliance, "management_ip"),
        "appliances.ranges": (m.NetworkAppliance, "ranges"),
        "appliances.addresses": (m.ApplianceAddress, "ip"), "lines.public_addresses": (m.PublicAddress, "address"),
        "overlays.overlay_ip": (m.OverlayMember, "overlay_ip"),
    }
    model, column = where[prop]
    with Session(_engine()) as s:
        found = {
            str(v) for value in s.exec(select(getattr(model, column))).all() if value
            for v in (value if isinstance(value, list) else [value])
        }
    assert found, f"the demo has no {prop}"
    return found


def test_no_address_is_left_when_all_are_hidden(limited):
    """Every property that holds an address is off: none of the demo's is in
    any answer, whatever record or sentence it could have come through."""
    props = [
        "networks.subnet", "interfaces.ip", "vips.ip", "reservations.ip", "appliances.management_ip",
        "appliances.addresses", "appliances.ranges", "lines.public_addresses", "overlays.overlay_ip",
    ]
    hidden = without(
        *props, "networks.gateway", "networks.dhcp_start", "networks.dhcp_end", "networks.dhcp_dns",
        "networks.addresses", "overlays.subnet", "overlays.tunnel_ip", "overlays.routes", "overlays.site_vpns",
        "sites.current_public_ip", "sites.speedtest_server", "pages.body",
        *(p for p, kind in t.PROPERTIES.items() if kind == t.NOTES),
    )
    values = set().union(*(_values(p) for p in props))
    answers = limited(hidden)
    assert [(p, v) for p, a in answers.items() for v in values if f'"{v}' in a or f" {v}" in a] == []


def test_an_area_left_out_is_off(limited):
    only = t.Limits(frozenset({"networks"}), frozenset({"networks.subnet"}))
    networks = limited.get("/api/networks", only).json()
    assert networks and all(n["description"] is None and "description" in n[t.WITHHELD] for n in networks)
    # A public range is a public address, wherever it is recorded.
    subnets = {n.subnet: t.is_public(n.subnet) for n in map(m.Network.model_validate, limited.user.get("/api/networks").json())}
    assert {n["subnet"] for n in networks} - {None} == {s for s, public in subnets.items() if not public}
    r = limited.get("/api/hosts", only)
    assert (r.status_code, r.json()["code"]) == (403, "limited_token_needs")


def test_a_token_that_reads_everything_misses_nothing(limited):
    """No rule hides what no property was taken from: only who wrote the row."""
    def withheld(value, at):
        if isinstance(value, dict):
            yield from (f"{at}.{f}" for f in value.get(t.WITHHELD, []))
            for k, v in value.items():
                yield from withheld(v, f"{at}.{k}")
        elif isinstance(value, list):
            for v in value:
                yield from withheld(v, at)

    who = (".user_id", ".tenant_id", ".created_by_token_id", ".updated_by", ".exported_by")
    missing = set()
    for path, answer in limited(ALL).items():
        if path.startswith("/api/") and not path.startswith("/api/inventory") and answer[:1] in "[{":
            missing |= {w for w in withheld(json.loads(answer), path) if not w.endswith(who)}
    assert missing == set()


def test_the_overlay_of_the_topology_has_its_own_data(limited):
    """The node and the edge between two sites are both called `overlay`."""
    def overlays(answer):
        return {n["id"]: n for n in answer["nodes"] if n["type"] == "overlay"}

    full = overlays(limited.user.get("/api/topology").json())
    assert full and overlays(limited.get("/api/topology", ALL).json()) == full
    aliased = overlays(limited.get("/api/topology", without("overlays.name", alias=True)).json())
    for id_, node in aliased.items():
        assert node["label"] == node["data"]["name"] == t.alias_of("overlays.name", id_.partition(":")[2])
        assert node["data"] == {**full[id_]["data"], "name": node["label"]}


def test_the_topology_of_a_network_tells_no_hidden_link(limited):
    """Its site, its way out and the virtual network it is in come with it,
    for who reads that they are."""
    with Session(_engine()) as s:
        app = s.exec(select(m.Network).where(m.Network.subnet == "10.180.1.0/24")).one()
        network_id, way_out = str(app.id), f"appliance:{app.way_out_id}"
        site = f"site:{app.site_id}"
        inside = s.exec(select(m.NetworkAppliance.id).where(m.NetworkAppliance.name == "vnet-x")).one()
        inside = f"appliance:{inside}"

    def nodes(limits):
        r = limited.get("/api/topology", limits, network_id=network_id)
        assert r.status_code == 200, r.text
        return {n["id"] for n in r.json()["nodes"]}

    full = nodes(None)
    whole = {n["id"] for n in limited.user.get("/api/topology").json()["nodes"]}
    assert {site, way_out, inside} <= full < whole and nodes(ALL) == full
    assert nodes(without("networks.way_out_id")) == full - {way_out}
    assert nodes(without("networks.site_id")) == full - {site}
    assert nodes(without("networks.cloud_network_id")) == full - {inside}


def test_a_filtered_topology_tells_no_hidden_overlay_or_vpn(limited):
    """An overlay or the site at the other end comes with a site or a network
    for who reads the member, the route or the VPN that links them."""
    with Session(_engine()) as s:
        focus = {
            "site_id": s.exec(select(m.Site.id)).all(),
            "network_id": s.exec(select(m.Network.id)).all(),
        }

    def linked(limits):
        """What stands in each filtered graph next to the site asked for."""
        found = {}
        for param, ids in focus.items():
            for id_ in map(str, ids):
                r = limited.get("/api/topology", limits, **{param: id_})
                assert r.status_code == 200, r.text
                found[param, id_] = {
                    n["id"] for n in r.json()["nodes"]
                    if n["type"] == "overlay" or param == "site_id" and n["type"] == "site" and n["id"] != f"site:{id_}"
                }
        return found

    links = {"overlays.members", "overlays.routes", "overlays.site_vpns"}
    full = linked(None)
    assert linked(ALL) == full
    assert not any(linked(without(*links)).values())
    for param in focus:  # each of the links brings something here
        assert any(ids for (by, _), ids in full.items() if by == param)
    for kept in links:
        some = linked(without(*links - {kept}))
        assert any(some.values()) and all(some[at] <= full[at] for at in full), kept


def test_without_limits_nothing_changes(limited):
    r = limited.get("/api/hosts", None)
    assert r.json() == limited.user.get("/api/hosts").json()
    assert t.WITHHELD not in r.text


def test_unreadable_limits_hide_everything(limited):
    assert t.read_limits(None) is None
    for stored in ({}, {"version": 2, "areas": {"hosts": {"show": ["hostname"]}}}, {"version": 1}, [], "x"):
        assert t.read_limits(stored) == t.NOTHING


def test_a_filter_on_a_hidden_property_is_refused(limited):
    path, name, needs = next(
        (p, q, n) for p, r in t.ROUTES.items() for q, n in r.filters.items() if n and "{" not in p
    )
    r = limited.get(path, without(*needs), **{name: "x"})
    assert (r.status_code, r.json()["code"]) == (403, "limited_token_needs"), r.text


def test_an_error_names_no_record(limited):
    from limited_answers import limited_body

    body = b'{"detail":"The network 10.20.0.0/24 is full","code":"network_full","params":{"subnet":"10.20.0.0/24"}}'
    left = json.loads(limited_body("GET", "/api/networks/{network_id}/next-ip", 409, body, ALL))
    assert left == {"detail": "network_full", "code": "network_full", "params": {}}


@pytest.mark.parametrize("path", ["/api/users/me", "/api/token-limits", "/api/tenants", "/api/search"])
def test_what_is_not_workspace_data_is_closed(limited, path):
    r = limited.get(path, ALL)
    assert r.status_code in (403, 404) and "alice" not in r.text


def test_the_export_says_it_is_not_a_backup(limited):
    doc = limited.get("/api/export", without("hosts.hostname")).json()
    assert doc["$schema"] == t.LIMITED_EXPORT_SCHEMA
    assert limited.user.post("/api/import", json=doc).status_code == 422


def test_an_inventory_leaves_out_what_it_cannot_name(limited):
    with Session(_engine()) as s:
        host = s.exec(
            select(m.Host).join(m.HostLabel, m.HostLabel.host_id == m.Host.id)
            .join(m.Interface, m.Interface.host_id == m.Host.id)
            .where(m.HostLabel.label_id == _inventory_label(s).id, m.Interface.addressing == "static")
            .order_by(m.Host.hostname)
        ).first()
        iface = s.exec(select(m.Interface).where(
            m.Interface.host_id == host.id, m.Interface.addressing == "static")).first()
        for other in s.exec(select(m.Interface).where(m.Interface.host_id == host.id)).all():
            other.ip, other.addressing = (None, "none") if other.id != iface.id else ("8.8.4.4", "static")
            s.add(other)
        s.commit()
    assert "8.8.4.4" in limited.get("/api/inventory/ssh-config", ALL).text
    left = limited.get("/api/inventory/ssh-config", without("lines.public_addresses"))
    assert left.status_code == 200 and "8.8.4.4" not in left.text
    assert limited.get("/api/inventory/ssh-config", without("hosts.hostname", alias=True)).status_code == 403


def _ssh_host(ip: str) -> str:
    """The first host with options, at `ip` and nowhere else."""
    with Session(_engine()) as s:
        host = s.exec(select(m.Host).where(m.Host.ssh_options.is_not(None)).order_by(m.Host.hostname)).first()
        first, *others = s.exec(select(m.Interface).where(
            m.Interface.host_id == host.id, m.Interface.addressing == "static")).all()
        first.ip = ip
        for other in others:
            other.ip, other.addressing = None, "none"
        s.commit()
        return str(host.id)


def test_the_ssh_command_needs_its_options_and_its_address(limited):
    host_id = _ssh_host("8.8.4.4")

    def ssh(limits):
        (row,) = limited.get("/api/hosts/overview", limits, host_id=host_id).json()
        return row["ssh"], "ssh" in row.get("_withheld", ())

    assert "8.8.4.4" in ssh(ALL)[0]["command"]
    for hidden in ("hosts.ssh_options", "interfaces.ip", "interfaces.host_id", "lines.public_addresses"):
        assert ssh(without(hidden)) == (None, True), hidden


def test_an_ssh_config_says_that_the_options_are_left_out(limited):
    """Always, whether a host has some or not: that would tell which."""
    said = "# the hosts' SSH options are left out: this token doesn't read them"
    path, no_options = "/api/inventory/ssh-config", without("hosts.ssh_options")

    def store(options):
        with Session(_engine()) as s:
            s.exec(update(m.Host).values(ssh_options=options))
            s.commit()

    store("User admin")
    assert "    User " in limited.get(path, ALL).text and said not in limited.get(path, ALL).text
    left = limited.get(path, no_options).text
    assert said in left.splitlines() and "    User " not in left and "    HostName " in left
    for stored in ("ProxyCommand touch /tmp/x", None):  # one no save takes, then none at all
        store(stored)
        assert limited.get(path, no_options).text == left


def test_which_purposes_read_the_ssh_options():
    reads = {key for key, limits in t.PURPOSES.items() if limits and limits.has("hosts.ssh_options")}
    # A jump host can send a connection elsewhere: no sync writes one unasked.
    writes = {key for key, limits in t.PURPOSES.items() if limits and "hosts.ssh_options" in limits.write}
    assert reads == {"inventory"} and writes == set()


# ------------------------------------------------------- choosing the limits

HOSTS = {"version": 1, "areas": {"hosts": {"show": ["role"], "alias": ["hostname"]}}}
WIDER = {"version": 1, "areas": {"hosts": {"show": ["role", "hostname"]}}}
TIGHTER = {"version": 1, "areas": {"hosts": {"show": [], "alias": ["hostname"]}}}


def _code(r):
    return r.status_code, r.json().get("code") or r.json()["detail"][0]["type"]


@pytest.fixture(params=["user", "workspace"])
def tokens(request, user_client):
    """The two kinds of token through one door: (url, the field and value of
    one that only reads, and of one that writes)."""
    if request.param == "user":
        return "/api/users/me/api-tokens", {"scope": "read"}, {"scope": "read-write"}, "user.api_token"
    tenant = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    return f"/api/tenants/{tenant}/tokens", {"role": "viewer"}, {"role": "manager"}, "tenant_token"


def test_limits_change_both_ways(user_client, make_client, tokens):
    url, reads, writes, audited = tokens
    created = user_client.post(url, json={"name": "agent", **reads, "limits": HOSTS})
    assert created.status_code == 201, created.text
    one = f"{url}/{created.json()['id']}"
    assert created.json()["limits"]["areas"]["hosts"] == {
        "show": ["role"], "alias": ["hostname"], "write": [], "create": False, "delete": False,
    }
    caller, headers = make_client(), {"Authorization": f"Bearer {created.json()['token']}"}

    def networks():
        return caller.get("/api/networks", headers=headers).status_code

    renamed = user_client.patch(one, json={"name": "agent 2"})
    assert renamed.json()["limits"] == created.json()["limits"]
    for limits in (TIGHTER, WIDER):
        changed = user_client.patch(one, json={"limits": limits})
        assert changed.status_code == 200, changed.text
        assert set(changed.json()["limits"]["areas"]["hosts"]["show"]) == set(limits["areas"]["hosts"]["show"])
        assert networks() == 403
    # Null takes them off, and the token's very next call reads everything.
    assert user_client.patch(one, json={"limits": None}).json()["limits"] is None
    assert networks() == 200
    assert user_client.patch(one, json={"limits": HOSTS}).json()["limits"] and networks() == 403
    # The token can't do it for itself.
    assert caller.patch(one, json={"limits": None}, headers=headers).status_code in (401, 403)
    with Session(_engine()) as s:
        events = [e for e in s.exec(select(m.AuditEvent)).all() if e.action == f"{audited}.limits"]
    assert len(events) == 4


WRITES = {"version": 1, "areas": {"hosts": {"show": ["role"], "write": ["hostname"], "create": True, "delete": True}}}


def test_only_a_token_that_writes_can_be_told_what(user_client, tokens):
    url, reads, writes, _ = tokens
    for one in ({"write": ["role"]}, {"create": True}, {"delete": True}):
        limits = {"version": 1, "areas": {"hosts": {"show": [], **one}}}
        assert _code(user_client.post(url, json={"name": "a", **reads, "limits": limits})) == (
            422, "token_limits_read_only"
        )
    reader = user_client.post(url, json={"name": "b", **reads, "limits": HOSTS}).json()["id"]
    assert _code(user_client.patch(f"{url}/{reader}", json={"limits": WRITES})) == (422, "token_limits_read_only")

    made = user_client.post(url, json={"name": "c", **writes, "limits": WRITES})
    assert made.status_code == 201, made.text
    hosts = made.json()["limits"]["areas"]["hosts"]
    assert hosts == {"show": ["role"], "alias": [], "write": ["hostname"], "create": True, "delete": True}


def _chosen(r) -> dict:
    return {area: props for area, props in r.json()["limits"]["areas"].items() if props}


def test_a_writer_made_a_reader_keeps_what_it_reads(user_client, tokens):
    url, reads, writes, audited = tokens
    one = f"{url}/{user_client.post(url, json={'name': 'c', **writes, 'limits': WRITES}).json()['id']}"
    refused = user_client.patch(one, json={**reads, "limits": WRITES})
    assert _code(refused) == (422, "token_limits_read_only")
    lowered = user_client.patch(one, json=reads)
    assert lowered.status_code == 200, lowered.text
    reader = {"show": ["role"], "alias": [], "write": [], "create": False, "delete": False}
    assert _chosen(lowered) == {"hosts": reader}
    with Session(_engine()) as s:
        assert [e for e in s.exec(select(m.AuditEvent)).all() if e.action == f"{audited}.limits"]
    raised = user_client.patch(one, json=writes)
    if "scope" in writes:  # a person's token is never raised
        assert _code(raised) == (422, "api_token_scope_raise")
    else:  # a manager with a reader's limits writes nothing until they say so
        assert raised.status_code == 200 and _chosen(raised) == {"hosts": reader}


def test_a_writer_that_would_read_nothing_of_a_kind_made_a_reader(user_client, tokens):
    """What it only wrote goes, and what is left is never "no limits"."""
    url, reads, writes, _ = tokens
    only_writes = {"version": 1, "areas": {"hosts": {"show": [], "write": ["role"]}}}
    made = user_client.post(url, json={"name": "c", **writes, "limits": only_writes})
    assert made.status_code == 201, made.text
    lowered = user_client.patch(f"{url}/{made.json()['id']}", json=reads)
    assert lowered.status_code == 200 and lowered.json()["limits"] is not None, lowered.text
    assert not any(a["show"] or a["write"] for a in _chosen(lowered).values())


@pytest.mark.parametrize("areas, code", [
    ({}, "token_limits_empty"),
    ({"printers": {"show": []}}, "token_limits_unknown"),
    ({"hosts": {"show": ["colour"]}}, "token_limits_unknown"),
    ({"hosts": {"show": [], "alias": ["role"]}}, "token_limits_alias"),
    ({"hosts": {"show": ["hostname"], "alias": ["hostname"]}}, "token_limits_alias"),
    ({"hosts": {"show": [], "write": ["colour"]}}, "token_limits_unknown"),
    ({"hosts": {"show": [], "write": ["site_id"]}}, "token_limits_not_writable"),
])
def test_limits_that_mean_nothing_are_refused(user_client, tokens, areas, code):
    url, _, writes, _ = tokens
    r = user_client.post(url, json={"name": "a", **writes, "limits": {"version": 1, "areas": areas}})
    assert _code(r) == (422, code)


def test_a_token_that_only_reads_writes_nothing(limited):
    token = limited.user.post(
        "/api/users/me/api-tokens", json={"name": "x", "scope": "read", "limits": HOSTS}
    ).json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    r = limited.user.post("/api/sites", json={"name": "site-z"}, headers=headers)
    assert (r.status_code, r.json()["code"]) == (403, "read_only_token")


def test_a_workspace_token_is_limited_too(user_client, make_client):
    tenant = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    scope = {"X-Tenant-ID": tenant}
    r = user_client.post("/api/hosts", json={"hostname": "nas-01", "kind": "physical"}, headers=scope)
    assert r.status_code == 201, r.text
    limits = {"version": 1, "areas": {"hosts": {"show": [], "alias": ["hostname"]}}}
    made = user_client.post(f"/api/tenants/{tenant}/tokens", json={"name": "a", "role": "viewer", "limits": limits})
    caller, headers = make_client(), {"Authorization": f"Bearer {made.json()['token']}"}
    hosts = caller.get("/api/hosts", headers=headers)
    assert hosts.json()[0]["hostname"].startswith("host-") and "nas-01" not in hosts.text
    assert caller.get("/api/networks", headers=headers).status_code == 403


def test_what_an_area_does_not_offer_is_dropped(user_client, tokens):
    """A report is never read back, and a scan is no record to create or delete."""
    url, _, writes, _ = tokens
    chosen = {"show": ["report", "ignored"], "write": ["report"], "create": True, "delete": True}
    r = user_client.post(url, json={"name": "a", **writes, "limits": {"version": 1, "areas": {"scans": chosen}}})
    assert r.status_code == 201, r.text
    assert _chosen(r) == {
        "scans": {"show": ["ignored"], "alias": [], "write": ["report"], "create": False, "delete": False},
    }


def test_which_purposes_have_to_do_with_scans():
    """The ones there were before are given nothing new, but the one that watches."""
    def of_scans(limits):
        return {(kind, p) for kind in ("show", "write") for p in getattr(limits, kind) if p.startswith("scans.")}

    assert {key: of_scans(limits) for key, limits in t.PURPOSES.items() if limits and "scans" in limits.areas} == {
        "monitoring": {("show", "scans.findings"), ("show", "scans.ignored")},
        "scanner": {("write", "scans.report")},
    }
    assert t.PURPOSES["scanner"] == t.Limits(frozenset({"scans"}), write=frozenset({"scans.report"}))


# ------------------------------------------------- the catalogue, the preview


def test_the_catalogue_offers_what_can_be_chosen(user_client):
    r = user_client.get("/api/token-limits")
    assert r.status_code == 200, r.text
    body = r.json()
    assert {(a["key"], p["key"]) for a in body["areas"] for p in a["properties"]} == {
        tuple(p.split(".")) for p in t.PROPERTIES
    }
    fixed = {
        flag: {f"{a['key']}.{p['key']}" for a in body["areas"] for p in a["properties"] if not p[flag]}
        for flag in ("writable", "readable")
    }
    assert fixed == {"writable": t.READ_ONLY, "readable": {"scans.report"}}
    assert [a["key"] for a in body["areas"] if not a["records"]] == ["scans"]
    for purpose in body["purposes"]:
        made = user_client.post(
            "/api/users/me/api-tokens",
            json={"name": purpose["key"], "scope": "read-write", "limits": purpose["limits"]},
        )
        assert made.status_code == 201 and made.json()["limits"] == purpose["limits"], made.text


def test_the_preview_is_what_the_token_gets(limited):
    limits = without("hosts.hostname", alias=True)
    for area in t.AREAS:
        r = limited.user.post("/api/token-limits/preview", json={"area": area, "limits": limits.stored()})
        assert r.status_code == 200 and bool(r.json()["record"]) == (area not in t.NO_RECORDS), (area, r.text)
    preview = limited.user.post("/api/token-limits/preview", json={"area": "hosts", "limits": limits.stored()})
    assert preview.json()["record"] in limited.get("/api/hosts", limits).json()
    assert limited.user.post("/api/token-limits/preview", json={"area": "x"}).status_code == 422


def test_the_preview_is_for_a_browser(limited, make_client):
    token = limited.user.post("/api/users/me/api-tokens", json={"name": "w", "scope": "read-write"}).json()["token"]
    r = make_client().post(
        "/api/token-limits/preview", json={"area": "hosts"}, headers={"Authorization": f"Bearer {token}"}
    )
    assert _code(r) == (403, "token_limits_browser_only")
