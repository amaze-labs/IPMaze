"""passkeys

Adds `user_passkey` and `used_challenge` (#663) and touches no other table.

Revision ID: 5b0e93c7a1d4
Revises: c4e81b7d2f36
Create Date: 2026-12-24 19:20:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import sqlmodel

import db_types


# revision identifiers, used by Alembic.
revision: str = '5b0e93c7a1d4'
down_revision: Union[str, Sequence[str], None] = 'c4e81b7d2f36'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'used_challenge',
        sa.Column('jti', sqlmodel.sql.sqltypes.AutoString(length=64), nullable=False),
        sa.Column('expires_at', db_types.UtcDateTime(), nullable=False),
        sa.PrimaryKeyConstraint('jti'),
    )
    op.create_index('ix_used_challenge_expires_at', 'used_challenge', ['expires_at'])

    op.create_table(
        'user_passkey',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('user_id', sa.Uuid(), nullable=False),
        sa.Column('name', sqlmodel.sql.sqltypes.AutoString(length=120), nullable=False),
        sa.Column('credential_id', sa.LargeBinary(), nullable=False),
        sa.Column('public_key', sa.LargeBinary(), nullable=False),
        sa.Column('algorithm', sa.Integer(), nullable=False),
        sa.Column('sign_count', sa.BigInteger(), nullable=False),
        sa.Column('transports', sqlmodel.sql.sqltypes.AutoString(), nullable=True),
        sa.Column('rp_id', sqlmodel.sql.sqltypes.AutoString(length=253), nullable=False),
        sa.Column('backup_eligible', sa.Boolean(), nullable=False),
        sa.Column('backed_up', sa.Boolean(), nullable=False),
        sa.Column('created_at', db_types.UtcDateTime(), nullable=False),
        sa.Column('last_used_at', db_types.UtcDateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ['user_id'], ['user.id'], name='fk_user_passkey_user_id_user', ondelete='CASCADE'
        ),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_user_passkey_credential_id', 'user_passkey', ['credential_id'], unique=True)
    op.create_index('ix_user_passkey_user_id', 'user_passkey', ['user_id'])


def downgrade() -> None:
    op.drop_table('user_passkey')
    op.drop_table('used_challenge')
