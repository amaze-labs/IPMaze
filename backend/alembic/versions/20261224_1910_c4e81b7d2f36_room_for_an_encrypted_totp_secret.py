"""room for an encrypted totp secret

Widens `user.mfa_secret` and nothing else. The app encrypts the values at
startup, when MFA_ENCRYPTION_KEYS is set: a migration has no business with keys.

Revision ID: c4e81b7d2f36
Revises: 9487c80cd054
Create Date: 2026-12-24 19:10:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = 'c4e81b7d2f36'
down_revision: Union[str, Sequence[str], None] = '9487c80cd054'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _resize(old: int, new: int) -> None:
    with op.batch_alter_table('user', schema=None) as batch_op:
        batch_op.alter_column(
            'mfa_secret',
            existing_type=sqlmodel.sql.sqltypes.AutoString(length=old),
            type_=sqlmodel.sql.sqltypes.AutoString(length=new),
            existing_nullable=True,
        )


def upgrade() -> None:
    _resize(64, 255)


def downgrade() -> None:
    user = sa.table('user', sa.column('mfa_secret', sa.String()))
    if op.get_bind().scalar(
        sa.select(sa.func.count()).select_from(user).where(user.c.mfa_secret.startswith('v1:'))
    ):
        raise RuntimeError(
            "Two-factor secrets are encrypted: the version before can't read them. "
            "Restore the copy of the database made before the upgrade."
        )
    _resize(255, 64)
