"""tenant tokens hashed (#323)

Every `tenant_token.token` is replaced by its SHA-256 (`token_hash`) and a
4-character `hint`, in place: service tokens keep working, they can no
longer be shown again. The downgrade can't turn a hash back into a token,
so it DELETES every service token (the old column is NOT NULL); rows they
created keep their data, `created_by_token_id` goes NULL.

Revision ID: e2aa846a7568
Revises: 30fae5e360dc
Create Date: 2026-11-04 10:32:04.218876

"""
import hashlib
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel

import db_types


# revision identifiers, used by Alembic.
revision: str = 'e2aa846a7568'
down_revision: Union[str, Sequence[str], None] = '30fae5e360dc'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('tenant_token', schema=None) as batch_op:
        batch_op.add_column(sa.Column('token_hash', sqlmodel.sql.sqltypes.AutoString(length=64), nullable=True))
        batch_op.add_column(sa.Column('hint', sqlmodel.sql.sqltypes.AutoString(length=8), nullable=True))
        batch_op.add_column(sa.Column('last_used_at', db_types.UtcDateTime(), nullable=True))

    # Hash in place, before the token column goes.
    t = sa.table('tenant_token', sa.column('id', sa.Uuid()), sa.column('token', sa.String()),
                 sa.column('token_hash', sa.String()), sa.column('hint', sa.String()))
    conn = op.get_bind()
    for tok_id, token in conn.execute(sa.select(t.c.id, t.c.token)).fetchall():
        conn.execute(
            t.update().where(t.c.id == tok_id).values(
                token_hash=hashlib.sha256(token.encode()).hexdigest(), hint=token[-4:]
            )
        )

    with op.batch_alter_table('tenant_token', schema=None) as batch_op:
        batch_op.alter_column('token_hash', existing_type=sqlmodel.sql.sqltypes.AutoString(length=64), nullable=False)
        batch_op.alter_column('hint', existing_type=sqlmodel.sql.sqltypes.AutoString(length=8), nullable=False)
        batch_op.drop_index(batch_op.f('ix_tenant_token_token'))
        batch_op.create_index(batch_op.f('ix_tenant_token_token_hash'), ['token_hash'], unique=True)
        batch_op.drop_column('token')


def downgrade() -> None:
    """Downgrade schema. Deletes every service token (see the docstring)."""
    op.execute(sa.text("DELETE FROM tenant_token"))
    with op.batch_alter_table('tenant_token', schema=None) as batch_op:
        batch_op.add_column(sa.Column('token', sa.VARCHAR(length=64), nullable=False))
        batch_op.drop_index(batch_op.f('ix_tenant_token_token_hash'))
        batch_op.create_index(batch_op.f('ix_tenant_token_token'), ['token'], unique=1)
        batch_op.drop_column('last_used_at')
        batch_op.drop_column('hint')
        batch_op.drop_column('token_hash')
