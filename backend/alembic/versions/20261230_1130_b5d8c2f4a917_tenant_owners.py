"""tenant owners (#738)

An owner is an admin with one more mark. Everybody who is an admin now can do
everything in their tenant, so each of them becomes an owner. A tenant without
an admin gets none, and is left as it is.

The version before doesn't know the mark: the tenant it creates during a
rolling update has none, until `name_missing_owners` (`account_deletion.py`)
runs, and an owner it demotes keeps a mark that means nothing. That is why no
CHECK holds the two together, and why every reader asks for both
(`owns` / `owning` in `models.py`).

Revision ID: b5d8c2f4a917
Revises: e7a4f71e00b2
Create Date: 2026-12-30 11:30:04.118305

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'b5d8c2f4a917'
down_revision: Union[str, Sequence[str], None] = 'e7a4f71e00b2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

membership = sa.table(
    'tenant_membership', sa.column('role', sa.String()), sa.column('is_owner', sa.Boolean())
)


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('tenant_membership', schema=None) as batch_op:
        batch_op.add_column(sa.Column('is_owner', sa.Boolean(), server_default='0', nullable=False))
    op.execute(membership.update().where(membership.c.role == 'admin').values(is_owner=sa.true()))


def downgrade() -> None:
    """Downgrade schema.

    Every admin can do again what the owners could."""
    with op.batch_alter_table('tenant_membership', schema=None) as batch_op:
        batch_op.drop_column('is_owner')
