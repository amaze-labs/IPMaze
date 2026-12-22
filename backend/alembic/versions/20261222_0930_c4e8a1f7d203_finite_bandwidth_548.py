"""finite bandwidth 548: drop the bandwidths stored as Infinity

The API accepted `1e999` (Infinity) as a site's or an Internet line's
bandwidth, and no export could then be written. It refuses it now; the ones
already stored become "not set". The bound is the largest finite double, and
PostgreSQL orders NaN above it.

Revision ID: c4e8a1f7d203
Revises: 22043c298fbf
Create Date: 2026-12-22 09:30:00

"""
from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'c4e8a1f7d203'
down_revision: Union[str, Sequence[str], None] = '22043c298fbf'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    for table in ("site", "uplink"):
        for column in ("download_mbps", "upload_mbps"):
            op.execute(f"UPDATE {table} SET {column} = NULL WHERE {column} > 1.7976931348623157e308")


def downgrade() -> None:
    """Downgrade schema."""
    # Nothing to undo: the values meant nothing.
