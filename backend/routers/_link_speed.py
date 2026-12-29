"""The speed to expect on a cable (#726): the lower of what its two ends run
at, port or interface alike. Derived at read time, never stored: moving the
cable or changing either end would falsify it. It is not a measured speed."""

from typing import Optional

from models import PORT_SPEED_RANK


def link_speed(one: Optional[str], other: Optional[str]) -> Optional[str]:
    """None while either end's speed is not recorded: the lower one of two
    can't be told from one."""
    if one is None or other is None:
        return None
    return min(one, other, key=PORT_SPEED_RANK.__getitem__)
