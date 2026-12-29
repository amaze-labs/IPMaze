"""What `/openapi.json` says a field accepts is what its validator accepts
(#421): the closed sets come from the code's own constants, and every
pattern matches exactly what its parser takes — never stricter (a client
would refuse a valid input), never looser where it can be exact."""

from __future__ import annotations

import itertools
import re

import pytest
from pydantic import ValidationError

import models as m
import schema_doc


@pytest.fixture(scope="module")
def schemas(app):
    return app.openapi()["components"]["schemas"]


def _string_branch(prop: dict) -> dict:
    """The schema of a property's string value, nullable or not."""
    branches = [b for b in prop.get("anyOf", [prop]) if b.get("type") == "string" and "enum" in b]
    assert len(branches) == 1, prop
    return branches[0]


# (schema, property, the constant its validator checks against). Every
# request model that carries the field is listed, so an Update that forgot
# the shared type shows here.
CLOSED_SETS = [
    *[(s, "role", m.ALLOWED_TENANT_ROLES) for s in ("InvitationCreate", "MemberRoleUpdate")],
    *[(s, "role", m.ALLOWED_TOKEN_ROLES) for s in ("TenantTokenCreate", "TenantTokenUpdate")],
    *[(s, "scope", m.API_TOKEN_SCOPES) for s in ("UserApiTokenCreate", "UserApiTokenUpdate")],
    *[(s, "security", m.ALLOWED_SECURITY) for s in ("WifiCreate", "WifiUpdate")],
    *[(s, "kind", m.ALLOWED_HOST_KINDS) for s in ("HostCreate", "HostUpdate")],
    *[(s, "addressing", m.ALLOWED_INTERFACE_ADDRESSING)
      for s in ("InterfaceCreate", "InterfaceUpdate")],
    *[(s, "topology", m.ALLOWED_OVERLAY_TOPOLOGIES) for s in ("OverlayCreate", "OverlayUpdate")],
    *[(s, "kind", m.ALLOWED_OVERLAY_MEMBER_KINDS)
      for s in ("OverlayMemberCreate", "OverlayMemberUpdate")],
    *[(s, f, allowed)
      for s in ("AppliancePortCreate", "AppliancePortUpdate",
                "AppliancePortDefaults", "AppliancePortRangeDefaults")
      for f, allowed in (("speed", m.ALLOWED_PORT_SPEEDS), ("media", m.ALLOWED_PORT_MEDIA))],
    *[(s, "role", m.ALLOWED_PORT_ROLES) for s in ("AppliancePortCreate", "AppliancePortUpdate")],
    *[(s, "mode", m.ALLOWED_BOND_MODES) for s in ("BondCreate", "BondUpdate")],
    *[(s, "color", m.SITE_COLORS) for s in ("SiteCreate", "SiteUpdate")],
    ("NetworkCreate", "kind", m.NETWORK_KINDS),
    *[(s, "role", m.HOST_ROLES) for s in ("HostCreate", "HostUpdate")],
    ("NetworkApplianceCreate", "kind", m.ALLOWED_APPLIANCE_KINDS),
    ("PanelBlock", "order", m.ALLOWED_PANEL_ORDERS), ("PanelBlock", "align", m.ALLOWED_PANEL_ALIGNS),
    ("UplinkWrite", "kind", m.ALLOWED_UPLINK_KINDS), ("UplinkWrite", "role", m.ALLOWED_UPLINK_ROLES),
    ("WifiVaultParams", "kdf", {m.WIFI_VAULT_KDF}),
    ("UserUpdate", "language", m.UI_LANGUAGES),
    # The import document (`/api/import`), documentation only there.
    ("SiteIn", "color", m.SITE_COLORS), ("WifiIn", "security", m.ALLOWED_SECURITY),
    ("NetworkIn", "kind", m.NETWORK_KINDS), ("HostIn", "kind", m.ALLOWED_HOST_KINDS),
    ("HostIn", "role", m.HOST_ROLES), ("InterfaceIn", "addressing", m.ALLOWED_INTERFACE_ADDRESSING),
    ("OverlayIn", "topology", m.ALLOWED_OVERLAY_TOPOLOGIES), ("OverlayMemberIn", "kind", m.ALLOWED_OVERLAY_MEMBER_KINDS),
    ("ApplianceIn", "kind", m.ALLOWED_APPLIANCE_KINDS), ("AppliancePortIn", "speed", m.ALLOWED_PORT_SPEEDS),
    ("AppliancePortIn", "media", m.ALLOWED_PORT_MEDIA), ("AppliancePortIn", "role", m.ALLOWED_PORT_ROLES),
    ("UplinkIn", "kind", m.ALLOWED_UPLINK_KINDS), ("UplinkIn", "role", m.ALLOWED_UPLINK_ROLES),
    ("BondIn", "mode", m.ALLOWED_BOND_MODES),
]


@pytest.mark.parametrize("schema,prop,allowed", CLOSED_SETS, ids=lambda v: v if isinstance(v, str) else "")
def test_a_closed_set_is_the_validators_own(schemas, schema, prop, allowed):
    documented = _string_branch(schemas[schema]["properties"][prop])["enum"]
    assert set(documented) == set(allowed)


# (schema, property): an address — or another field with a format —,
# documented by a format or a pattern.
FORMATTED = [
    *[(s, f) for s in ("SiteCreate", "SiteUpdate") for f in ("public_subnet",)],
    ("SitePublicIpUpdate", "public_ip"), ("AgentReport", "public_ip"),
    *[(s, f) for s in ("SiteVpnCreate", "SiteVpnUpdate") for f in ("ip_a", "ip_b")],
    *[(s, f) for s in ("NetworkCreate", "NetworkUpdate")
      for f in ("subnet", "gateway", "dhcp_start", "dhcp_end")],
    ("IpReservationCreate", "ip"),
    *[(s, f) for s in ("InterfaceCreate", "InterfaceUpdate", "VipCreate", "VipUpdate") for f in ("ip", "mac")],
    *[(s, "ip") for s in ("BondCreate", "BondUpdate")],
    *[(s, f) for s in ("NetworkApplianceCreate", "ApplianceUpdate") for f in ("management_ip", "management_mac")],
    ("UplinkWrite", "public_address"),
    *[(s, "address") for s in ("PublicAddressCreate", "PublicAddressUpdate")],
    *[(s, "band") for s in ("WifiCreate", "WifiUpdate")], ("WifiVaultParams", "verifier"),
    *[(s, "subnet") for s in ("OverlayCreate", "OverlayUpdate", "OverlayRouteCreate", "OverlayRouteUpdate",
                              "MeshEntryIn")],
    *[(s, "overlay_ip") for s in ("OverlayMemberCreate", "OverlayMemberUpdate")], ("MeshInterfaceIn", "ip"),
    *[(s, "email") for s in ("UserUpdate", "RegisterRequest")],
]


# (schema, property, the bounds its validator checks): `minimum` / `maximum`
# are the validator's own, inclusive like it.
BOUNDED = [
    *[(s, "latitude", (-90, 90)) for s in ("SiteCreate", "SiteUpdate")],
    *[(s, "longitude", (-180, 180)) for s in ("SiteCreate", "SiteUpdate")],
    *[(s, "vlan", (1, 4094)) for s in ("NetworkCreate", "NetworkUpdate")],
    *[(s, "metric", (1, 9999)) for s in ("OverlayRouteCreate", "OverlayRouteUpdate")],
]


@pytest.mark.parametrize("schema,prop,bounds", BOUNDED, ids=lambda v: v if isinstance(v, str) else "")
def test_a_bounded_number_says_its_bounds(schemas, schema, prop, bounds):
    prop_schema = schemas[schema]["properties"][prop]
    number = next(b for b in prop_schema.get("anyOf", [prop_schema]) if b.get("type") in ("number", "integer"))
    assert (number["minimum"], number["maximum"]) == bounds


def _format_doc(prop: dict) -> dict:
    """The string branch of a formatted field — not its "blank = none" one."""
    blank = (schema_doc.BLANK, schema_doc.EMPTY)
    branches = [b for b in prop.get("anyOf", [prop]) if b.get("type") == "string" and b not in blank]
    assert len(branches) == 1, prop
    return branches[0]


@pytest.mark.parametrize("schema,prop", FORMATTED, ids=lambda v: v)
def test_a_formatted_field_says_its_format(schemas, schema, prop):
    doc = _format_doc(schemas[schema]["properties"][prop])
    assert {"format", "pattern", "anyOf"} & doc.keys(), doc


def test_the_dns_servers_are_addresses(schemas):
    dns = schemas["NetworkCreate"]["properties"]["dhcp_dns"]["anyOf"][0]["items"]
    assert dns["anyOf"] == [{"format": "ipv4"}, {"format": "ipv6"}]


def test_the_workspace_header_is_a_uuid(app):
    doc = app.openapi()
    header = next(
        p for p in doc["paths"]["/api/sites"]["get"]["parameters"] if p["name"] == "X-Tenant-ID"
    )
    # Absent or a UUID, never offered as null: sent, that is `X-Tenant-ID: null`.
    assert (header["schema"]["type"], header["schema"]["format"]) == ("string", "uuid")
    assert "anyOf" not in header["schema"]
    assert header["required"] is False


def test_no_parameter_is_offered_as_null(app):
    offered = [
        (path, p["name"])
        for path, item in app.openapi()["paths"].items() for op in item.values()
        for p in op.get("parameters", [])
        if {"type": "null"} in p["schema"].get("anyOf", []) or p["schema"].get("type") == "null"
    ]
    assert offered == []


# ---------------------------------------------------------------------
# Patterns against their parsers: the same verdict on every sample.
# ---------------------------------------------------------------------

def _accepts(parse, value: str) -> bool:
    try:
        parse(value)
    except ValueError:
        return False
    return True


def _cidr_samples():
    octets = ["0", "7", "10", "99", "100", "199", "249", "250", "255", "256", "300", "01", "00", "-1", "", " 1", "١"]
    for a, b in itertools.product(octets, ["0", "255", "08"]):
        yield f"{a}.20.{b}.0"
        yield f"10.{a}.0.{b}"
    suffixes = ["", "/0", "/8", "/24", "/32", "/33", "/024", "/0032", "/", "/-1", "/+8", "/ 8", "/8 ", "/1.5",
                "/255.255.255.0", "/0.0.0.255", "/255.255.0.255", "/255.255.255.255", "/0.0.0.0",
                "/255.255.255.000", "/255.255.255.0/8", "/x", "/٨"]
    for addr, suffix in itertools.product(["10.20.0.0", "10.20.0.7", "192.168.1.255", "1.2.3"], suffixes):
        yield addr + suffix
    yield from ["", " ", "10.20.0.0/24\n", " 10.20.0.0/24", "::1", "fe80::/64", "10.20.0.0.0/24", "a.b.c.d"]


def _mac_samples():
    yield from [
        "aa:bb:cc:dd:ee:ff", "AA-BB-CC-DD-EE-FF", "aabbccddeeff", "AABB.CCDD.EEFF", "aa bb cc dd ee ff",
        " aa:bb:cc:dd:ee:ff ", ":aabbccddeeff-", "a-a-b-b-c-c-d-d-e-e-f-f", "aa:bb:cc:dd:ee", "aa:bb:cc:dd:ee:ff:00",
        "gg:bb:cc:dd:ee:ff", "", "--", "aa:bb:cc:dd:ee:f", "aa\tbb:cc:dd:ee:ff", "aa:bb:cc:dd:ee:ff\n",
        "０a:bb:cc:dd:ee:ff",
    ]


def _band_samples():
    yield from ["2.4 Ghz", "5 Ghz", "6 Ghz", "2.4 Ghz,5 Ghz", " 2.4 Ghz , 5 Ghz ,6 Ghz", "5 Ghz,5 Ghz", "5Ghz",
                "5 GHz", "2,4 Ghz", "", ",", "5 Ghz,", ",5 Ghz", "5 Ghz,,6 Ghz", "2.4 Ghz;5 Ghz", "2x4 Ghz",
                "5 Ghz\t,\t6 Ghz"]


def _envelope_samples():
    iv, body = "A" * 16, "b" * 22
    yield from [f"ipmzv1:{iv}:{body}", f"ipmzv1:{iv}:{body}-_", f"ipmzv1:{iv[:-1]}:{body}",
                f"ipmzv1:{iv}:{body[:-1]}", f"ipmzv2:{iv}:{body}", f"ipmzv1:{iv}:{body}=", "ipmzv1:", "plain"]


def _verifier(v):
    m.WifiVaultParams._validate_verifier(v)


@pytest.mark.parametrize(
    "pattern,parse,samples",
    [
        (schema_doc.IPV4_CIDR_PATTERN, m._normalize_ipv4_subnet, _cidr_samples),
        (schema_doc.MAC_PATTERN, m._normalize_mac, _mac_samples),
        (m.WIFI_BAND_PATTERN, m._check_wifi_band, _band_samples),
        (m._WIFI_SECRET_RE.pattern, _verifier, _envelope_samples),
    ],
    ids=["ipv4-cidr", "mac", "wifi-band", "wifi-envelope"],
)
def test_a_pattern_takes_exactly_what_its_parser_takes(pattern, parse, samples):
    regex = re.compile(pattern)
    disagree = [
        (s, _accepts(parse, s)) for s in samples() if bool(regex.fullmatch(s)) != _accepts(parse, s)
    ]
    assert disagree == []


def _ip_samples():
    yield from ["203.0.113.8", "2001:db8::1", "::", "::ffff:10.0.0.1", "fe80::1%eth0", "1.2.3", "2001:db8:::1",
                "gggg::1", "10.0.0.256", "", " 203.0.113.8", "203.0.113.8 ", "localhost", "vpn.example.net",
                "-bad.example.net", "a" * 64 + ".example.net", "under_score.example.net", "999.1.1.1"]


def _network_samples():
    yield from _cidr_samples()
    yield from ["2001:db8::/48", "2001:db8::1/64", "::/0", "::1/128", "2001:db8::/129", "2001:db8::/0048",
                "fe80::%eth0/64", "2001:db8::/ffff::", "2001:db8::/-1"]


def _public_subnet(v):
    # "" is the field's other branch (no public subnet), not this pattern's.
    if m._check_public_subnet(v) is None:
        raise ValueError(v)


def _uplink_address(v):
    if m._validate_public_address(v) is None:  # blank: the field's other branch
        raise ValueError(v)


def _padded_network_samples():
    for v in _network_samples():
        yield from (v, f" {v}", f"{v}\t")


@pytest.mark.parametrize(
    "pattern,parse,samples",
    [
        (schema_doc.CIDR_ANY_PATTERN, _public_subnet, _network_samples),
        (schema_doc.VPN_ENDPOINT_PATTERN, m._normalize_vpn_endpoint, _ip_samples),
        (schema_doc.IPV4_TRIMMED_PATTERN, lambda v: m.IPv4Address(v.strip()), _ip_samples),
        (schema_doc.CIDR_ANY_TRIMMED_PATTERN, _uplink_address, _padded_network_samples),
    ],
    ids=["cidr-any", "vpn-endpoint", "ipv4-trimmed", "uplink-address"],
)
def test_a_loose_pattern_still_takes_all_its_parser_takes(pattern, parse, samples):
    """IPv6 and hostnames are described by a SUPERSET: whatever the parser
    takes must match; the pattern may take more (a 9-group IPv6)."""
    regex = re.compile(pattern)
    refused = [s for s in samples() if _accepts(parse, s) and not regex.fullmatch(s)]
    assert refused == []


def test_a_null_the_api_refuses_is_not_offered(schemas):
    assert schemas["SiteUpdate"]["properties"]["speedtest_expected"]["type"] == "boolean"


def test_every_mask_the_parser_takes_and_no_other():
    """After the `/`, a netmask or a hostmask: every 4-octet combination of
    the octets a mask is made of, against `ipaddress`."""
    regex = re.compile(schema_doc.IPV4_CIDR_PATTERN)
    octets = ["0", "1", "3", "15", "127", "128", "192", "240", "254", "255", "253", "2"]
    disagree = []
    for combo in itertools.product(octets, repeat=4):
        v = "10.20.0.0/" + ".".join(combo)
        if bool(regex.fullmatch(v)) != _accepts(m._normalize_ipv4_subnet, v):
            disagree.append(v)
    assert disagree == []


# ---------------------------------------------------------------------
# The sweep: a field named like a closed set or an address, in ANY request
# body (the import document included), is documented — so a new model that
# forgets the shared type fails here, not in a client.
# ---------------------------------------------------------------------

CLOSED_NAMES = {"kind", "role", "mode", "media", "speed", "addressing", "topology", "order", "align",
                "security", "scope", "kdf", "color", "language"}
ADDRESS_NAMES = {"ip", "mac", "subnet", "gateway", "dhcp_start", "dhcp_end", "ip_a", "ip_b", "public_ip",
                 "public_subnet", "public_address", "overlay_ip", "management_ip", "management_mac", "band",
                 "email"}


def _request_schemas(doc) -> set[str]:
    comps, seen = doc["components"]["schemas"], set()

    def walk(node):
        if isinstance(node, dict):
            ref = node.get("$ref")
            if ref and ref.split("/")[-1] not in seen:
                seen.add(ref.split("/")[-1])
                walk(comps[ref.split("/")[-1]])
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    for item in doc["paths"].values():
        for op in item.values():
            walk(op.get("requestBody", {}))
    return seen


def test_every_request_field_named_like_a_set_or_an_address_is_documented(app):
    doc = app.openapi()
    comps = doc["components"]["schemas"]
    bare = []
    for name in sorted(_request_schemas(doc)):
        for prop, schema in comps[name].get("properties", {}).items():
            strings = [b for b in schema.get("anyOf", [schema]) if b.get("type") == "string"]
            if not strings:
                continue
            documented = any({"enum", "format", "pattern", "anyOf"} & b.keys() for b in strings)
            if prop in CLOSED_NAMES | ADDRESS_NAMES and not documented:
                bare.append(f"{name}.{prop}")
    assert bare == []


def test_no_number_takes_a_boolean(app):
    """Pydantic alone reads `true` as 1 (`NOT_BOOL` in models.py)."""
    from routers import overlay_sites, transfer

    comps = app.openapi()["components"]["schemas"]
    numbers, taken = 0, []
    for name in sorted(_request_schemas(app.openapi())):
        for prop, schema in comps[name].get("properties", {}).items():
            branches = schema.get("anyOf", [schema])
            in_list = any(b.get("items", {}).get("type") in ("integer", "number") for b in branches)
            if not in_list and not any(b.get("type") in ("integer", "number") for b in branches):
                continue
            numbers += 1
            model = next(getattr(mod, name) for mod in (m, transfer, overlay_sites) if hasattr(mod, name))
            try:
                model.model_validate({prop: [True] if in_list else True})
                errors = []
            except ValidationError as exc:
                errors = exc.errors()
            # a date is read from a number too, and refuses it on its own
            if not any(e["loc"][0] == prop and e["type"] in ("float_type", "datetime_type") for e in errors):
                taken.append(f"{name}.{prop}")
    assert numbers and taken == []
