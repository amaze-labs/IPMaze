"""What a token's limits may become (#688): one rule for a person's `ipmz_`
tokens and a workspace's `ipmzt_` ones."""
from typing import Optional, Union

from api_errors import api_error
from models import TenantTokenCreate, TenantTokenUpdate, UserApiTokenCreate, UserApiTokenUpdate
from token_limits import read_limits


def settle_limits(
    stored: Optional[dict],
    body: Union[TenantTokenCreate, TenantTokenUpdate, UserApiTokenCreate, UserApiTokenUpdate],
    *,
    can_write: bool,
) -> Optional[dict]:
    """The limits to store: `stored` when the request doesn't name them, none
    when it says null. Only a token that can write has something to write in
    them: 422 when the request says it, and dropped when a stored one stops."""
    named = "limits" in body.model_fields_set
    limits = (body.limits.limits() if body.limits else None) if named else read_limits(stored)
    if limits is None:
        return None
    if limits.writes and not can_write:
        if named:
            raise api_error("token_limits_read_only")
        limits = limits.read_part()
    return limits.stored()
