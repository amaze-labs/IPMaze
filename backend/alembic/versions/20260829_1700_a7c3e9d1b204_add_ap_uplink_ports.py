"""add intrinsic uplink ports to existing access points

Revision ID: a7c3e9d1b204
Revises: 0a9542be5150
Create Date: 2026-08-29 17:00:00

Data migration, no schema change: every access point gets port 0 (role
"uplink", label "Uplink") if it doesn't have one — the router now creates
it with the AP.

The rows are written here, against the columns of this revision — never
through the live model or its helpers (#547): they gained `printed_number`,
which a later migration adds, and this one failed on it.
"""
from datetime import datetime, timezone
from typing import Sequence, Union
from uuid import uuid4

from alembic import op
import sqlalchemy as sa

import db_types


# revision identifiers, used by Alembic.
revision: str = 'a7c3e9d1b204'
down_revision: Union[str, Sequence[str], None] = '0a9542be5150'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    conn = op.get_bind()
    appliance = sa.table(
        "network_appliance",
        *(sa.column(c, sa.Uuid()) for c in ("id", "user_id", "tenant_id", "created_by_token_id")),
        sa.column("kind", sa.String()),
    )
    port = sa.table(
        "appliance_port",
        *(sa.column(c, sa.Uuid()) for c in ("id", "appliance_id", "user_id", "tenant_id", "created_by_token_id")),
        sa.column("number", sa.Integer()),
        sa.column("label", sa.String()),
        sa.column("role", sa.String()),
        sa.column("poe", sa.Boolean()),
        *(sa.column(c, db_types.UtcDateTime()) for c in ("created_at", "updated_at")),
    )
    has_uplink = (
        sa.select(port.c.id).where(port.c.appliance_id == appliance.c.id, port.c.number == 0).exists()
    )
    rows = conn.execute(
        sa.select(
            appliance.c.id, appliance.c.user_id, appliance.c.tenant_id, appliance.c.created_by_token_id
        ).where(appliance.c.kind == "ap", ~has_uplink)
    ).all()
    now = datetime.now(timezone.utc)
    for appliance_id, user_id, tenant_id, token_id in rows:
        conn.execute(
            port.insert().values(
                id=uuid4(), appliance_id=appliance_id, number=0, label="Uplink", role="uplink", poe=False,
                user_id=user_id, tenant_id=tenant_id, created_by_token_id=token_id,
                created_at=now, updated_at=now,
            )
        )


def downgrade() -> None:
    """Downgrade schema."""
    # The uplink rows are real ports; leaving them in place is harmless and
    # loses nothing. Nothing to undo.
