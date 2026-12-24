"""recovery codes hashed with argon2id

Each stored SHA-256 becomes the Argon2id hash of that SHA-256, with a salt of
its own, so the codes people have printed keep working. About 0.2 s for each
account with two-factor on. The downgrade changes nothing: a hash can't be
turned back. The version before then refuses those codes, and works again with
them after the next upgrade.

Revision ID: 9487c80cd054
Revises: a33387aa9302
Create Date: 2026-12-24 15:44:27.583091

"""
import json
from typing import Sequence, Union

from alembic import op
from passlib.hash import argon2
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '9487c80cd054'
down_revision: Union[str, Sequence[str], None] = 'a33387aa9302'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# As in mfa.py on this day; the parameters are stored with each hash.
_hasher = argon2.using(type="ID", memory_cost=19456, time_cost=2, parallelism=1)

_user = sa.table(
    'user', sa.column('id', sa.Uuid()), sa.column('mfa_recovery_codes', sa.String())
)


def _to_convert(bind) -> list[tuple]:
    rows = bind.execute(
        sa.select(_user.c.id, _user.c.mfa_recovery_codes)
        .where(_user.c.mfa_recovery_codes.is_not(None))
    ).fetchall()
    return [
        (user_id, raw) for user_id, raw in rows
        if any(not h.startswith('$argon2') for h in json.loads(raw))
    ]


def upgrade() -> None:
    bind = op.get_bind()
    # Hash first, write after: the hashing is the slow part, and on PostgreSQL
    # a written row stays locked to the end, under the version still serving.
    # A code spent there meanwhile changes the list: that row is read again.
    while rows := _to_convert(bind):
        converted = [
            (user_id, raw, json.dumps([
                h if h.startswith('$argon2') else _hasher.hash(h) for h in json.loads(raw)
            ]))
            for user_id, raw in rows
        ]
        for user_id, raw, hashed in converted:
            bind.execute(
                sa.update(_user)
                .where(_user.c.id == user_id, _user.c.mfa_recovery_codes == raw)
                .values(mfa_recovery_codes=hashed)
            )


def downgrade() -> None:
    pass
