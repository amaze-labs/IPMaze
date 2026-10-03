"""mac addresses upper case

Revision ID: d5cb5d399e8f
Revises: 083ac310176c
Create Date: 2026-10-03 12:06:52.198705

"""
import re
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = 'd5cb5d399e8f'
down_revision: Union[str, Sequence[str], None] = '083ac310176c'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# (table, MAC column) — every MAC the schema stores.
MAC_COLUMNS = (
    ("interface", "mac"),
    ("vip", "mac"),
    ("network_appliance", "management_mac"),
)

_HEX = re.compile(r"[0-9A-F]{12}")


def _canonical(v: str) -> str:
    """`models._normalize_mac` frozen as of this revision, but lenient: a
    stored value that is not a MAC (the old validator let some through) is
    kept, trimmed and upper-cased, rather than lost or refused."""
    cleaned = v.replace("-", "").replace(":", "").replace(" ", "").upper()
    if _HEX.fullmatch(cleaned):
        return ":".join(cleaned[i:i + 2] for i in range(0, 12, 2))
    return v.strip().upper()


def upgrade() -> None:
    """MACs are stored upper case (#194). Every write path normalises
    them now, but rows written before the normaliser (ebe3772) kept the
    case and separators they were typed with: rewrite every stored MAC to
    the canonical AA:BB:CC:DD:EE:FF form, or upper-cased as it is when it
    is not a MAC. Data only — no schema change, no table rebuild."""
    conn = op.get_bind()
    for table, column in MAC_COLUMNS:
        t = sa.table(table, sa.column("id"), sa.column(column))
        col = t.c[column]
        rows = conn.execute(sa.select(t.c.id, col).where(col.is_not(None))).all()
        for row_id, mac in rows:
            new = _canonical(mac) or None
            if new != mac:
                conn.execute(t.update().where(t.c.id == row_id).values({column: new}))


def downgrade() -> None:
    """Nothing to undo: the original case and separators carry no meaning."""
