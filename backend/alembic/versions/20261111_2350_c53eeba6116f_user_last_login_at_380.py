"""user last_login_at 380: when each user last signed in

A nullable `user.last_login_at`, written from now on where a sign-in
completes (`dependencies.mark_signed_in`). Existing users start from what
the audit log still knows: their latest `auth.login.success` (kept
`AUDIT_RETENTION_DAYS`, 90 days by default). Older sign-ins are gone, so
the rest stay NULL ("none recorded yet") — never guessed from created_at.

Revision ID: c53eeba6116f
Revises: d64e6281a4a1
Create Date: 2026-11-11 23:50:06.260044

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel
import db_types


# revision identifiers, used by Alembic.
revision: str = 'c53eeba6116f'
down_revision: Union[str, Sequence[str], None] = 'd64e6281a4a1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('user', schema=None) as batch_op:
        batch_op.add_column(sa.Column('last_login_at', db_types.UtcDateTime(), nullable=True))

    # Same column type on both sides (naive UTC), so MAX compares like for
    # like on SQLite (ISO strings) and PostgreSQL alike.
    op.execute(sa.text(
        'UPDATE "user" SET last_login_at = ('
        ' SELECT MAX(a.created_at) FROM audit_event a'
        ' WHERE a.actor_user_id = "user".id AND a.action = \'auth.login.success\')'
    ))


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('user', schema=None) as batch_op:
        batch_op.drop_column('last_login_at')
