"""Data invariants for network appliances that a schema migration can't
express — shared by the Alembic data migration that introduced them and by
the tests that prove them.

Today: every access point has its intrinsic uplink port (number 0, role
"uplink"). New APs get it from the router; this backfills the ones created
before it existed.
"""

from __future__ import annotations

from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import insert, select, text

from models import (
    AP_UPLINK_PORT_LABEL,
    AP_UPLINK_PORT_NUMBER,
    AppliancePort,
    NetworkAppliance,
)


def intrinsic_uplink_values(appliance_id, *, user_id, tenant_id, created_by_token_id) -> dict:
    """Column values for an AP's intrinsic uplink port, owned like the AP."""
    now = datetime.now(timezone.utc)
    return {
        "id": uuid4(),
        "appliance_id": appliance_id,
        "number": AP_UPLINK_PORT_NUMBER,
        # It is named "Uplink", never by a number (#519).
        "printed_number": None,
        "label": AP_UPLINK_PORT_LABEL,
        "role": "uplink",
        "poe": False,
        "user_id": user_id,
        "tenant_id": tenant_id,
        "created_by_token_id": created_by_token_id,
        "created_at": now,
        "updated_at": now,
    }


def backfill_ap_uplinks(conn) -> int:
    """Insert port 0 for every AP that lacks one. `conn` is a SQLAlchemy
    Connection (the migration's `op.get_bind()`, or `engine.begin()` in
    tests). Idempotent; returns how many rows were inserted."""
    a = NetworkAppliance.__table__
    p = AppliancePort.__table__
    has_uplink = (
        select(p.c.id)
        .where(p.c.appliance_id == a.c.id, p.c.number == AP_UPLINK_PORT_NUMBER)
        .exists()
    )
    rows = conn.execute(
        select(a.c.id, a.c.user_id, a.c.tenant_id, a.c.created_by_token_id)
        .where(a.c.kind == "ap", ~has_uplink)
    ).all()
    for appliance_id, user_id, tenant_id, token_id in rows:
        conn.execute(
            insert(p).values(
                **intrinsic_uplink_values(
                    appliance_id, user_id=user_id, tenant_id=tenant_id,
                    created_by_token_id=token_id,
                )
            )
        )
    return len(rows)
