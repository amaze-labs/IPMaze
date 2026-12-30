"""What `/openapi.json` says a field accepts (#421) — documentation ONLY.

A validator (`AfterValidator`, `field_validator`) is invisible to the JSON
Schema, so a field it restricts used to be documented as any string. The
annotations here put what the validator ALREADY accepts into the schema:
`enum` from the same constant the check uses, a `format`, or a `pattern`
built to match exactly what the parser takes. They never validate anything
— the runtime check stays the validator's, so no request accepted before is
refused now.

The rule for every keyword written here: the schema may not be STRICTER than
the API. A value the schema refuses but the API accepts makes a schema-driven
client refuse a valid input, and the contract run (`negative_data_rejection`)
fail. `tests/test_schema_doc.py` checks each pattern against its parser.
"""

from __future__ import annotations

from typing import Any, Iterable


# Keywords about the whole field, not its string branch.
_ABOUT = {"description", "examples"}

# What a validator turns into null: any blank string, or only "".
BLANK = {"type": "string", "pattern": r"^\s*$"}
EMPTY = {"type": "string", "maxLength": 0}


class SchemaDoc:
    """`Annotated[...]` metadata adding JSON Schema keywords to a field's
    schema. On a nullable type (`Annotated[Optional[str], ...]`) they go on
    the string branch. `blank_ok`: the validator turns a blank string into
    null, so a blank string is documented as accepted too — `"empty"` when
    only "" is (whitespace is refused)."""

    def __init__(self, *, blank_ok: bool | str = False, **keywords: Any):
        self.keywords = keywords
        self.blank_ok = blank_ok

    def __get_pydantic_json_schema__(self, core_schema, handler):
        schema = handler(core_schema)
        branches = schema.get("anyOf")
        strings = [b for b in branches or () if b.get("type") == "string"]
        about = {k: v for k, v in self.keywords.items() if k in _ABOUT}
        for target in strings or [schema]:
            target.update({k: v for k, v in self.keywords.items() if k not in _ABOUT})
        if self.blank_ok:
            blank = dict(EMPTY if self.blank_ok == "empty" else BLANK)
            if branches is None:
                schema = {"anyOf": [schema, blank]}
            else:
                branches.insert(len(strings), blank)
        schema.update(about)
        return schema

    def but(self, **changes: Any) -> "SchemaDoc":
        """The same keywords, with `changes` (e.g. `blank_ok=True`)."""
        blank_ok = changes.pop("blank_ok", self.blank_ok)
        return SchemaDoc(blank_ok=blank_ok, **{**self.keywords, **changes})


def enum_of(allowed: Iterable[str]) -> SchemaDoc:
    """A closed set. A set is listed sorted; a tuple keeps its own order
    (the order the UI shows it in)."""
    values = list(allowed) if isinstance(allowed, (tuple, list)) else sorted(allowed)
    return SchemaDoc(enum=values)


# --- Addresses -------------------------------------------------------------
# `ipaddress` takes a dotted quad of decimal octets 0-255 with no leading
# zero, ASCII digits only — exactly this.
_OCTET = r"(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])"
_IPV4 = rf"{_OCTET}(\.{_OCTET}){{3}}"
# After the `/`: a prefix length (`IPv4Network` takes leading zeros there),
# or a netmask or hostmask written as an address — the 33 of each, spelt as
# `ipaddress` spells them.
_PREFIX = r"0*(3[0-2]|[12]?[0-9])"


def _masks(full: str, partial: tuple[str, ...], rest: str) -> str:
    """Every mask as `full` octets, then one `partial`, then `rest` octets:
    a netmask is 255s, a step, 0s; a hostmask the reverse."""
    step = "(" + "|".join(partial) + ")"
    alts = [rf"{full}\.{full}\.{full}\.{full}"]
    for i in range(4):
        alts.append(r"\.".join([full] * i + [step] + [rest] * (3 - i)))
    return "|".join(alts)


_MASK = (
    _masks("255", ("254", "252", "248", "240", "224", "192", "128", "0"), "0")
    + "|"
    + _masks("0", ("1", "3", "7", "15", "31", "63", "127", "255"), "255")
)

# `IPv4Network(v, strict=False)`: an address, with or without `/prefix`
# (host bits allowed, they are cleared) or `/netmask`.
IPV4_CIDR_PATTERN = rf"^{_IPV4}(/({_PREFIX}|{_MASK}))?$"
IPV4_CIDR_DESCRIPTION = (
    "An IPv4 subnet: `10.20.0.0/24`. Host bits are cleared (`10.20.0.7/24` "
    "is stored as `10.20.0.0/24`), a netmask is accepted for the prefix "
    "(`10.20.0.0/255.255.255.0`), and an address alone is a `/32`."
)

# `_normalize_mac`: twelve hex digits, any case, with `:`, `-` or spaces
# anywhere between them (`aa:bb:cc:dd:ee:ff`, `AA-BB-CC-DD-EE-FF`). Dots,
# `aabb.ccdd.eeff`, are refused.
MAC_PATTERN = r"^[-: ]*([0-9A-Fa-f][-: ]*){12}$"
MAC_DESCRIPTION = (
    "A MAC address, stored as `AA:BB:CC:DD:EE:FF`. Any case, separated by "
    "`:`, `-`, spaces or nothing (`aa-bb-cc-dd-ee-ff`, `aabbccddeeff`)."
)

# IPv6 has no exact pattern worth its length: this one is a SUPERSET of what
# `ip_network` takes (hex digits, `:` and `.`, at least one `:`, an optional
# zone and prefix), enough to tell a client it's an IPv6 network.
_IPV6_LOOSE = r"[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*(%[^/\s]+)?(/[0-9]+)?"
# `_FQDN_RE` (models.py) without its overall length look-ahead: RFC 1123
# labels separated by dots.
_HOSTNAME = r"([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?"

# `ip_network(v, strict=False)`, either family.
CIDR_ANY_PATTERN = rf"^({_IPV4}(/({_PREFIX}|{_MASK}))?|{_IPV6_LOOSE})$"
# `_normalize_vpn_endpoint`: trimmed, an address of either family or a
# hostname (an IPv4 address is a hostname of digits, so it is covered).
VPN_ENDPOINT_PATTERN = rf"^\s*({_HOSTNAME}|{_IPV6_LOOSE})\s*$"
# `_validate_public_address` (an uplink's): trimmed, a subnet or an address
# of either family.
CIDR_ANY_TRIMMED_PATTERN = rf"^\s*({_IPV4}(/({_PREFIX}|{_MASK}))?|{_IPV6_LOOSE})\s*$"
# An IPv4 address, surrounding whitespace allowed (the route trims it).
IPV4_TRIMMED_PATTERN = rf"^\s*{_IPV4}\s*$"

IPV4 = SchemaDoc(format="ipv4")
CIDR_ANY = SchemaDoc(
    pattern=CIDR_ANY_PATTERN,
    description="An IPv4 or IPv6 subnet (`203.0.113.8/29`, `2001:db8::/48`) or a single address.",
)
VPN_ENDPOINT = SchemaDoc(
    pattern=VPN_ENDPOINT_PATTERN,
    description="An IPv4 or IPv6 address, or a hostname (`vpn.example.net`, for a dynamic DNS name).",
)
PUBLIC_ADDRESS = SchemaDoc(
    pattern=CIDR_ANY_TRIMMED_PATTERN, blank_ok=True,
    description="The line's fixed public address or subnet, IPv4 or IPv6 (`203.0.113.8`, `198.51.100.0/29`). Blank = none.",
)
PUBLIC_ADDRESS_VALUE = SchemaDoc(
    pattern=CIDR_ANY_TRIMMED_PATTERN,
    description=(
        "A public IP or subnet, IPv4 or IPv6 (`203.0.113.8`, `198.51.100.24/30`). "
        "A `/32` or a `/128` is stored as the IP; a subnet with host bits set is refused."
    ),
)
PUBLIC_ADDRESS_IMPORTED = SchemaDoc(
    # Anything is taken, so the pattern is one of two: a backup restores.
    anyOf=[{"pattern": CIDR_ANY_TRIMMED_PATTERN}, {"description": "What an older version stored."}],
    description="A public IP or subnet, IPv4 or IPv6. What is neither is kept as it is, with a warning.",
)
IPV4_TRIMMED = SchemaDoc(pattern=IPV4_TRIMMED_PATTERN, description="An IPv4 address.")
IPV4_CIDR = SchemaDoc(pattern=IPV4_CIDR_PATTERN, description=IPV4_CIDR_DESCRIPTION)
MAC = SchemaDoc(pattern=MAC_PATTERN, description=MAC_DESCRIPTION)
UUID = SchemaDoc(format="uuid")
# `vlan_ranges.parse`; the ids' own bounds and a range's order are the API's to say.
VLAN_RANGES = SchemaDoc(
    pattern=r"^ *[0-9]{1,4}( *- *[0-9]{1,4})? *(, *[0-9]{1,4}( *- *[0-9]{1,4})? *)*$",
    description=(
        "VLAN ids and ranges, 1 to 4094: `20,30,60-65`; `1-4094` = every VLAN. Stored in order, "
        "without repeats and with neighbours joined (`20,21,22` is `20-22`)."
    ),
)


# `ip_address()`: either family. (A zone index, `fe80::1%eth0`, is taken too
# and not described: no client sends one for these fields.)
IP_ANY = SchemaDoc(anyOf=[{"format": "ipv4"}, {"format": "ipv6"}])


class NotNull:
    """An `Optional[...]` field whose null is REFUSED: optional only so that
    leaving it out is told apart from setting it. The schema drops the null."""

    def __get_pydantic_json_schema__(self, core_schema, handler):
        schema = handler(core_schema)
        rest = [b for b in schema.get("anyOf", ()) if b.get("type") != "null"]
        if len(rest) == 1:
            del schema["anyOf"]
            schema.update(rest[0])
        return schema


NOT_NULL = NotNull()


# What pydantic takes for a `datetime` next to an ISO 8601 string: seconds,
# or milliseconds past ±2e10, for the years 1 to 9999.
UNIX_TIME = {"type": "number", "minimum": -62135596800000, "exclusiveMaximum": 253402300800000}


class OrUnixTime:
    """`Annotated[...]` metadata of a `datetime` a caller sends (#719): the
    number it is also read from, documented. An answer never carries one."""

    def __get_pydantic_json_schema__(self, core_schema, handler):
        schema = handler(core_schema)
        return {"anyOf": [schema, dict(UNIX_TIME)]} if handler.mode == "validation" else schema
