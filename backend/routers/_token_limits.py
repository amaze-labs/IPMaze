"""What a token's limits may become (#688): one rule for a person's `ipmz_`
tokens and a workspace's `ipmzt_` ones."""
from typing import Optional

from api_errors import api_error
from models import TokenLimits
from token_limits import read_limits


def settle_limits(stored: Optional[dict], wanted: Optional[TokenLimits], *, can_write: bool) -> Optional[dict]:
    """The limits to store: `wanted`, or `stored` when the request says
    nothing. Only for a token that doesn't write (what it wrote would tell what
    it can't read), and only tighter than before: the token may sit somewhere
    because of what it couldn't read."""
    limits = wanted.limits() if wanted else None
    before = read_limits(stored)
    if can_write and (limits or before) is not None:
        raise api_error("token_limits_read_only")
    if limits is None:
        return stored
    if before is not None and not limits.within(before):
        raise api_error("token_limits_raise")
    return limits.stored()
