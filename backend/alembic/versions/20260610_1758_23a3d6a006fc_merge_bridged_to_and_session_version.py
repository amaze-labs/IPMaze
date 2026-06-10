"""merge heads: interface bridged_to + user session version

Two migrations branched off 17ba7a93e788 (b3a17c5d9e02 from the interface
bridging work, 2421e9975d93 from the security hardening merge). This no-op
merge rejoins them into a single head so `alembic upgrade head` resolves.

Revision ID: 23a3d6a006fc
Revises: b3a17c5d9e02, 2421e9975d93
Create Date: 2026-06-10 17:58:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '23a3d6a006fc'
down_revision: Union[str, Sequence[str], None] = ('b3a17c5d9e02', '2421e9975d93')
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    pass


def downgrade() -> None:
    """Downgrade schema."""
    pass
