"""PoE across a cable (#583): what a port supplies against what the device at
the other end needs. Derived at read time from the two recorded facts and the
cable, never stored: moving the cable or changing either end would falsify it."""

from typing import Literal, Optional

from models import POE_STANDARD_RANK

# `powered`: the port supplies PoE and nothing recorded says it is not enough.
# `short`: the device needs a higher standard than the port's.
# `none`: the device takes PoE, the port supplies none.
PoeState = Literal["powered", "short", "none"]


def poe_state(needed: Optional[str], poe: bool, standard: Optional[str]) -> Optional[PoeState]:
    """The state of a device needing `needed` on a port supplying `poe` /
    `standard`; None when the device takes no PoE. An unrecorded or passive
    standard at either end has no rank, so it is never called short."""
    if needed is None:
        return None
    if not poe:
        return "none"
    want, have = POE_STANDARD_RANK.get(needed), POE_STANDARD_RANK.get(standard)
    if want is not None and have is not None and want > have:
        return "short"
    return "powered"
