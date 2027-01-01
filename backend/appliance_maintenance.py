"""Every access point has its intrinsic uplink port (number 0, role
"uplink"): what the appliances router and the importer create it with. The
APs from before it existed got theirs from migration a7c3e9d1b204, which
writes its own columns on purpose (#547)."""

from __future__ import annotations

from datetime import datetime, timezone
from uuid import uuid4

from models import AP_UPLINK_PORT_LABEL, AP_UPLINK_PORT_NUMBER


def intrinsic_uplink_values(appliance_id, *, user_id, tenant_id, created_by_token_id) -> dict:
    """Column values for an AP's intrinsic uplink port, owned like the AP."""
    now = datetime.now(timezone.utc)
    return {
        "id": uuid4(),
        "appliance_id": appliance_id,
        "number": AP_UPLINK_PORT_NUMBER,
        # It is named "Uplink", never by a number (#519).
        "printed_number": None,
        "number_prefix": "",
        "label": AP_UPLINK_PORT_LABEL,
        "role": "uplink",
        "poe": False,
        "disabled": False,
        "user_id": user_id,
        "tenant_id": tenant_id,
        "created_by_token_id": created_by_token_id,
        "created_at": now,
        "updated_at": now,
    }
