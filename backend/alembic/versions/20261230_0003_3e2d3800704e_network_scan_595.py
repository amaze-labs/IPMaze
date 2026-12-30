"""network scan 595

What a scanner found on a network (#595): its last scan, the answers of that
scan, and the devices somebody chose not to be told about. Only new tables and
a new column with a default: nothing recorded changes.

Revision ID: 3e2d3800704e
Revises: 24a33255d725
Create Date: 2026-12-30 00:03:10.751396

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import sqlmodel

import db_types


# revision identifiers, used by Alembic.
revision: str = '3e2d3800704e'
down_revision: Union[str, Sequence[str], None] = '24a33255d725'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _lock() -> None:
    """Every lock of the whole change, before its first statement."""
    if op.get_bind().dialect.name == 'postgresql':
        op.execute('LOCK TABLE tenant_token IN SHARE ROW EXCLUSIVE MODE')
        op.execute('LOCK TABLE network IN ACCESS EXCLUSIVE MODE')


def upgrade() -> None:
    """Upgrade schema."""
    _lock()
    with op.batch_alter_table('network', schema=None) as batch_op:
        batch_op.add_column(sa.Column('scan_ignores_pool', sa.Boolean(), server_default='0', nullable=False))
    op.create_table(
        'network_scan',
        sa.Column('network_id', sa.Uuid(), nullable=False),
        sa.Column('method', sqlmodel.sql.sqltypes.AutoString(length=8), nullable=False),
        sa.Column('scanned_at', db_types.UtcDateTime(), nullable=False),
        sa.Column('interval_seconds', sa.Integer(), nullable=True),
        sa.Column('excluded', sa.JSON(), nullable=False),
        sa.Column('created_by_token_id', sa.Uuid(), nullable=True),
        sa.ForeignKeyConstraint(
            ['created_by_token_id'], ['tenant_token.id'], name='fk_network_scan_created_by_token_id_tenant_token',
            ondelete='SET NULL',
        ),
        sa.ForeignKeyConstraint(
            ['network_id'], ['network.id'], name='fk_network_scan_network_id_network', ondelete='CASCADE'
        ),
        sa.PrimaryKeyConstraint('network_id'),
    )
    op.create_index(op.f('ix_network_scan_created_by_token_id'), 'network_scan', ['created_by_token_id'], unique=False)
    op.create_table(
        'network_scan_answer',
        sa.Column('network_id', sa.Uuid(), nullable=False),
        sa.Column('ip', sqlmodel.sql.sqltypes.AutoString(length=45), nullable=False),
        sa.Column('macs', sa.JSON(), nullable=False),
        sa.Column('name', sqlmodel.sql.sqltypes.AutoString(length=253), nullable=True),
        sa.Column('port', sa.Integer(), nullable=True),
        sa.ForeignKeyConstraint(
            ['network_id'], ['network.id'], name='fk_network_scan_answer_network_id_network', ondelete='CASCADE'
        ),
        sa.PrimaryKeyConstraint('network_id', 'ip'),
    )
    op.create_table(
        'network_scan_ignore',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('network_id', sa.Uuid(), nullable=False),
        sa.Column('mac', sqlmodel.sql.sqltypes.AutoString(length=17), nullable=True),
        sa.Column('ip', sqlmodel.sql.sqltypes.AutoString(length=45), nullable=True),
        sa.Column('note', sqlmodel.sql.sqltypes.AutoString(length=120), nullable=True),
        sa.Column('vendor', sqlmodel.sql.sqltypes.AutoString(length=100), nullable=True),
        sa.Column('last_ip', sqlmodel.sql.sqltypes.AutoString(length=45), nullable=True),
        sa.Column('last_seen_at', db_types.UtcDateTime(), nullable=True),
        sa.Column('created_at', db_types.UtcDateTime(), nullable=False),
        sa.CheckConstraint('(mac IS NULL) <> (ip IS NULL)', name='ck_network_scan_ignore_mac_or_ip'),
        sa.ForeignKeyConstraint(
            ['network_id'], ['network.id'], name='fk_network_scan_ignore_network_id_network', ondelete='CASCADE'
        ),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('network_id', 'ip', name='uq_network_scan_ignore_ip'),
        sa.UniqueConstraint('network_id', 'mac', name='uq_network_scan_ignore_mac'),
    )


def downgrade() -> None:
    """Downgrade schema."""
    _lock()
    op.drop_table('network_scan_ignore')
    op.drop_table('network_scan_answer')
    op.drop_index(op.f('ix_network_scan_created_by_token_id'), table_name='network_scan')
    op.drop_table('network_scan')
    with op.batch_alter_table('network', schema=None) as batch_op:
        batch_op.drop_column('scan_ignores_pool')
