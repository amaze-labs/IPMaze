"""limits of a read token

Revision ID: a62537415bdb
Revises: 9e252afe01c4
Create Date: 2026-12-28 20:42:06.983588

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = 'a62537415bdb'
down_revision: Union[str, Sequence[str], None] = '9e252afe01c4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('tenant_token', schema=None) as batch_op:
        batch_op.add_column(sa.Column('limits', sa.JSON(none_as_null=True), nullable=True))

    with op.batch_alter_table('user_api_token', schema=None) as batch_op:
        batch_op.add_column(sa.Column('limits', sa.JSON(none_as_null=True), nullable=True))



def downgrade() -> None:
    """Downgrade schema."""
    # The version before knows no limits: a limited token would read everything.
    # It stops working instead (no value hashes to this).
    for table in ('user_api_token', 'tenant_token'):
        op.execute(f"UPDATE {table} SET token_hash = 'limited-' || id WHERE limits IS NOT NULL")
    with op.batch_alter_table('user_api_token', schema=None) as batch_op:
        batch_op.drop_column('limits')

    with op.batch_alter_table('tenant_token', schema=None) as batch_op:
        batch_op.drop_column('limits')
