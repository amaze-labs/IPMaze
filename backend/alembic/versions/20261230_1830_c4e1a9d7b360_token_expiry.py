"""tokens that expire (#741)

Revision ID: c4e1a9d7b360
Revises: b5d8c2f4a917
Create Date: 2026-12-30 18:30:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

import db_types


# revision identifiers, used by Alembic.
revision: str = 'c4e1a9d7b360'
down_revision: Union[str, Sequence[str], None] = 'b5d8c2f4a917'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    if op.get_bind().dialect.name == 'postgresql':
        # Every lock before the first change: the version before is serving.
        op.execute('LOCK TABLE user_api_token, tenant_token IN ACCESS EXCLUSIVE MODE')

    # The tokens there never expire, as before.
    with op.batch_alter_table('tenant_token', schema=None) as batch_op:
        batch_op.add_column(sa.Column('expires_at', db_types.UtcDateTime(), nullable=True))

    with op.batch_alter_table('user_api_token', schema=None) as batch_op:
        batch_op.add_column(sa.Column('expires_at', db_types.UtcDateTime(), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    # The version before would take a token that expires, or has, for ever: it
    # stops working instead (no value hashes to this).
    op.execute("UPDATE user_api_token SET token_hash = 'expiring-' || id WHERE expires_at IS NOT NULL")
    op.execute("UPDATE tenant_token SET token_hash = 'expiring-' || id WHERE expires_at IS NOT NULL")

    with op.batch_alter_table('user_api_token', schema=None) as batch_op:
        batch_op.drop_column('expires_at')

    with op.batch_alter_table('tenant_token', schema=None) as batch_op:
        batch_op.drop_column('expires_at')
