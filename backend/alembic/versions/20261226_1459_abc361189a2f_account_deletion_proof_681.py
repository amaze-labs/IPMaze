"""account deletion proof 681: the confirmations passed to delete an account

A new table, and nothing else changes. The version before doesn't know it: an
account it deletes during a rolling update takes its row along (CASCADE).

Revision ID: abc361189a2f
Revises: 98e837ca6b82
Create Date: 2026-12-26 14:59:01.196137

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

import db_types


# revision identifiers, used by Alembic.
revision: str = 'abc361189a2f'
down_revision: Union[str, Sequence[str], None] = '98e837ca6b82'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        'account_deletion_proof',
        sa.Column('user_id', sa.Uuid(), nullable=False),
        sa.Column('jti', sa.String(length=64), nullable=False),
        sa.Column('factor_passed', sa.Boolean(), nullable=False),
        sa.Column('email_passed', sa.Boolean(), nullable=False),
        sa.Column('email_code_hash', sa.String(length=64), nullable=True),
        sa.Column('email_address', sa.String(length=320), nullable=True),
        sa.Column('email_tries', sa.Integer(), nullable=False),
        sa.Column('expires_at', db_types.UtcDateTime(), nullable=False),
        sa.ForeignKeyConstraint(['user_id'], ['user.id'], name='fk_account_deletion_proof_user_id_user', ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('user_id'),
    )


def downgrade() -> None:
    """Downgrade schema. What it holds is worth fifteen minutes."""
    op.drop_table('account_deletion_proof')
