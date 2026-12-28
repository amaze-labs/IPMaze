"""What a token's limits may become (#688): one rule for a person's `ipmz_`
tokens and a workspace's `ipmzt_` ones."""
from typing import Optional, Union

from api_errors import api_error
from models import TenantTokenCreate, TenantTokenUpdate, UserApiTokenCreate, UserApiTokenUpdate


def settle_limits(
    stored: Optional[dict],
    body: Union[TenantTokenCreate, TenantTokenUpdate, UserApiTokenCreate, UserApiTokenUpdate],
    *,
    can_write: bool,
) -> Optional[dict]:
    """The limits to store: `stored` when the request doesn't name them, none
    when it says null. Only for a token that doesn't write: what it wrote would
    tell what it can't read."""
    limits = stored
    if "limits" in body.model_fields_set:
        limits = body.limits.limits().stored() if body.limits else None
    if can_write and limits is not None:
        raise api_error("token_limits_read_only")
    return limits
