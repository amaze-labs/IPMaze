"""VLANs as text, `20,30,60-65` (#632): what a port carries tagged. Text and
not a list of ids: a trunk that carries every VLAN is `1-4094`, not 4094 rows
of an export that the importer would then refuse to read."""

import re
from typing import Iterable, Optional

from api_errors import invalid

VLAN_MIN, VLAN_MAX = 1, 4094
VLAN_RANGES_MAX = 1000  # characters

_ITEM = re.compile(r"([0-9]{1,4})(?: *- *([0-9]{1,4}))?")


def _runs(text: str) -> list[list[int]]:
    """A text's ranges in order, overlaps and neighbours joined. Work by the
    ranges, never by their ids: an import reads one text per port. Raises the
    API's error."""
    if len(text) > VLAN_RANGES_MAX:
        raise invalid("vlan_ranges_too_long", max_length=VLAN_RANGES_MAX)
    if not text.strip():
        return []
    found = []
    for item in text.split(","):
        match = _ITEM.fullmatch(item.strip(" "))
        if not match:
            raise invalid("vlan_ranges_invalid")
        first = int(match[1])
        last = int(match[2] or first)
        if not (VLAN_MIN <= first <= VLAN_MAX and VLAN_MIN <= last <= VLAN_MAX):
            raise invalid("vlan_out_of_range")
        if first > last:
            raise invalid("vlan_ranges_invalid")
        found.append((first, last))
    runs: list[list[int]] = []
    for first, last in sorted(found):
        if runs and first <= runs[-1][1] + 1:
            runs[-1][1] = max(runs[-1][1], last)
        else:
            runs.append([first, last])
    return runs


def _written(runs: list[list[int]]) -> Optional[str]:
    """None for no VLAN: nothing recorded."""
    return ",".join(str(a) if a == b else f"{a}-{b}" for a, b in runs) or None


def parse(text: str) -> set[int]:
    """The ids of a text; none for a blank one."""
    return {n for a, b in _runs(text) for n in range(a, b + 1)}


def to_text(ids: Iterable[int]) -> Optional[str]:
    """The one way a set of ids is written: in order, neighbours joined."""
    runs: list[list[int]] = []
    for n in sorted(ids):
        if runs and n == runs[-1][1] + 1:
            runs[-1][1] = n
        else:
            runs.append([n, n])
    return _written(runs)


def normalize(text: Optional[str]) -> Optional[str]:
    return None if text is None else _written(_runs(text))
