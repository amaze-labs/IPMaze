"""uplink interface 597: an Internet line on a router host's interface

Before, a line belonged to a router appliance's WAN port. A router that runs
as a VM has none: its line is on an interface. `port_id` becomes nullable,
`interface_id` is added, and a row has exactly one of the two.

Revision ID: e7c1b4d95a20
Revises: 684b393df751
Create Date: 2026-12-23 17:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'e7c1b4d95a20'
down_revision: Union[str, Sequence[str], None] = '684b393df751'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

CHECK = 'ck_uplink_port_or_interface'


def upgrade() -> None:
    """Upgrade schema."""
    if op.get_bind().dialect.name == 'postgresql':
        # The next revision, in the same transaction, needs `site` and the
        # tables its foreign keys name. All of them now, in the order the app
        # takes them, so the version still running can't be in between (#610).
        # Only what a foreign key needs on the others: they stay readable.
        op.execute('LOCK TABLE "user", tenant, tenant_token IN SHARE ROW EXCLUSIVE MODE')
        op.execute('LOCK TABLE site, uplink IN ACCESS EXCLUSIVE MODE')
        op.execute('LOCK TABLE interface, vip IN SHARE ROW EXCLUSIVE MODE')
    with op.batch_alter_table('uplink', schema=None) as batch_op:
        batch_op.add_column(sa.Column('interface_id', sa.Uuid(), nullable=True))
        batch_op.alter_column('port_id', existing_type=sa.Uuid(), nullable=True)
        batch_op.create_foreign_key(
            'fk_uplink_interface_id_interface', 'interface', ['interface_id'], ['id'], ondelete='CASCADE'
        )
        batch_op.create_index(batch_op.f('ix_uplink_interface_id'), ['interface_id'], unique=True)
        batch_op.create_check_constraint(CHECK, '(port_id IS NULL) <> (interface_id IS NULL)')


def downgrade() -> None:
    """Downgrade schema. The older code has no place for an interface's line:
    those rows go."""
    uplink = sa.table('uplink', sa.column('port_id', sa.Uuid()))
    op.execute(uplink.delete().where(uplink.c.port_id.is_(None)))

    with op.batch_alter_table('uplink', schema=None) as batch_op:
        batch_op.drop_constraint(CHECK, type_='check')
        batch_op.drop_index(batch_op.f('ix_uplink_interface_id'))
        batch_op.drop_constraint('fk_uplink_interface_id_interface', type_='foreignkey')
        batch_op.drop_column('interface_id')
        batch_op.alter_column('port_id', existing_type=sa.Uuid(), nullable=False)
