"""addresses a token is used from

Revision ID: c0ae8cfde6c1
Revises: a62537415bdb
Create Date: 2026-12-28 22:34:04.696604

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel

import db_types


# revision identifiers, used by Alembic.
revision: str = 'c0ae8cfde6c1'
down_revision: Union[str, Sequence[str], None] = 'a62537415bdb'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table('token_address',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('user_token_id', sa.Uuid(), nullable=True),
    sa.Column('tenant_token_id', sa.Uuid(), nullable=True),
    sa.Column('ip', sqlmodel.sql.sqltypes.AutoString(length=45), nullable=False),
    sa.Column('first_seen_at', db_types.UtcDateTime(), nullable=False),
    sa.Column('last_seen_at', db_types.UtcDateTime(), nullable=False),
    sa.CheckConstraint('(user_token_id IS NULL) <> (tenant_token_id IS NULL)', name='ck_token_address_one_token'),
    sa.ForeignKeyConstraint(['tenant_token_id'], ['tenant_token.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_token_id'], ['user_api_token.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('tenant_token_id', 'ip', name='uq_token_address_tenant_token_ip'),
    sa.UniqueConstraint('user_token_id', 'ip', name='uq_token_address_user_token_ip')
    )
    with op.batch_alter_table('token_address', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_token_address_last_seen_at'), ['last_seen_at'], unique=False)



def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('token_address', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_token_address_last_seen_at'))

    op.drop_table('token_address')
