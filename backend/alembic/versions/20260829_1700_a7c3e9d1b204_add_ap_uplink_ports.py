"""add intrinsic uplink ports to existing access points

Revision ID: a7c3e9d1b204
Revises: 0a9542be5150
Create Date: 2026-08-29 17:00:00

Data migration, no schema change: every access point gets port 0 (role
"uplink", label "Uplink") if it doesn't have one — the router now creates
it with the AP. See appliance_maintenance.backfill_ap_uplinks.
"""
from typing import Sequence, Union

from alembic import op

from appliance_maintenance import backfill_ap_uplinks


# revision identifiers, used by Alembic.
revision: str = 'a7c3e9d1b204'
down_revision: Union[str, Sequence[str], None] = '0a9542be5150'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    backfill_ap_uplinks(op.get_bind())


def downgrade() -> None:
    """Downgrade schema."""
    # The uplink rows are real ports; leaving them in place is harmless and
    # loses nothing. Nothing to undo.
