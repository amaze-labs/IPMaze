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

import re
from ipaddress import IPv4Network
from typing import Any, Iterable


BLANK = {"type": "string", "pattern": r"^\s*$"}


class SchemaDoc:
    """`Annotated[...]` metadata adding JSON Schema keywords to a field's
    schema. On a nullable type (`Annotated[Optional[str], ...]`) they go on
    the string branch. `blank_ok`: the validator turns a blank string into
    null, so a blank string is documented as accepted too."""

    def __init__(self, *, blank_ok: bool = False, **keywords: Any):
        self.keywords = keywords
        self.blank_ok = blank_ok

    def __get_pydantic_json_schema__(self, core_schema, handler):
        schema = handler(core_schema)
        branches = schema.get("anyOf")
        strings = [b for b in branches or () if b.get("type") == "string"]
        for target in strings or [schema]:
            target.update(self.keywords)
        if self.blank_ok:
            if branches is None:
                schema = {"anyOf": [schema, dict(BLANK)]}
            else:
                branches.insert(len(strings), dict(BLANK))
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
_MASKS = sorted(
    {str(IPv4Network(f"0.0.0.0/{n}").netmask) for n in range(33)}
    | {str(IPv4Network(f"0.0.0.0/{n}").hostmask) for n in range(33)}
)
_MASK = "|".join(re.escape(m) for m in _MASKS)

# `IPv4Network(v, strict=False)`: an address, with or without `/prefix`
# (host bits allowed, they are cleared) or `/netmask`.
IPV4_CIDR_PATTERN = rf"^{_IPV4}(/({_PREFIX}|{_MASK}))?$"
IPV4_CIDR_DESCRIPTION = (
    "An IPv4 subnet: `10.20.0.0/24`. Host bits are cleared (`10.20.0.7/24` "
    "is stored as `10.20.0.0/24`), a netmask is accepted for the prefix "
    "(`10.20.0.0/255.255.255.0`), and an address alone is a `/32`."
)

# `_normalize_mac`: twelve hex digits, any case, with `:`, `-` or spaces
# anywhere between them — `aa:bb:cc:dd:ee:ff`, `AA-BB-CC-DD-EE-FF`,
# `aabb.ccdd.eeff` is NOT one (dots are refused).
MAC_PATTERN = r"^[-: ]*([0-9A-Fa-f][-: ]*){12}$"
MAC_DESCRIPTION = (
    "A MAC address, stored as `AA:BB:CC:DD:EE:FF`. Any case, separated by "
    "`:`, `-`, spaces or nothing (`aa-bb-cc-dd-ee-ff`, `aabbccddeeff`)."
)

IPV4 = SchemaDoc(format="ipv4")
IPV4_CIDR = SchemaDoc(pattern=IPV4_CIDR_PATTERN, description=IPV4_CIDR_DESCRIPTION)
MAC = SchemaDoc(pattern=MAC_PATTERN, description=MAC_DESCRIPTION)
UUID = SchemaDoc(format="uuid")


def ip_any() -> SchemaDoc:
    """`ip_address()`: IPv4 or IPv6."""
    return SchemaDoc(anyOf=[{"format": "ipv4"}, {"format": "ipv6"}])
