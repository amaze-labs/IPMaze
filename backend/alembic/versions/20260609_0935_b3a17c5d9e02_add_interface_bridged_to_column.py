"""add interface bridged_to column

Revision ID: b3a17c5d9e02
Revises: 17ba7a93e788
Create Date: 2026-06-09 09:35:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = 'b3a17c5d9e02'
down_revision: Union[str, Sequence[str], None] = '17ba7a93e788'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    # Intra-host virtual stacking (Proxmox-style): the SAME-HOST interface
    # this one is bridged to (vmbr0 → vlan69). Self-FK, SET NULL on delete of
    # the target so the pointing interface survives.
    with op.batch_alter_table('interface', schema=None) as batch_op:
        batch_op.add_column(
            sa.Column('bridged_to_interface_id', sa.Uuid(), nullable=True)
        )
        batch_op.create_index(
            batch_op.f('ix_interface_bridged_to_interface_id'),
            ['bridged_to_interface_id'],
            unique=False,
        )
        batch_op.create_foreign_key(
            'fk_interface_bridged_to_interface_id_interface',
            'interface',
            ['bridged_to_interface_id'],
            ['id'],
            ondelete='SET NULL',
        )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('interface', schema=None) as batch_op:
        batch_op.drop_constraint(
            'fk_interface_bridged_to_interface_id_interface',
            type_='foreignkey',
        )
        batch_op.drop_index(
            batch_op.f('ix_interface_bridged_to_interface_id')
        )
        batch_op.drop_column('bridged_to_interface_id')
