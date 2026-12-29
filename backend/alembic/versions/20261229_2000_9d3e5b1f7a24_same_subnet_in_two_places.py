"""same subnet in two places

A subnet is unique in its virtual network or at its site (#724), checked in
code (`routers/_subnet_place.py`): Personal's index said once per account.

Revision ID: 9d3e5b1f7a24
Revises: 4be1d7c06a52
Create Date: 2026-12-29 20:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
from sqlalchemy import text


# revision identifiers, used by Alembic.
revision: str = '9d3e5b1f7a24'
down_revision: Union[str, Sequence[str], None] = '4be1d7c06a52'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_INDEX = "uq_network_personal_subnet"
_WHERE = "tenant_id IS NULL AND kind = 'site'"


def upgrade() -> None:
    """Upgrade schema."""
    op.drop_index(_INDEX, table_name='network')


def downgrade() -> None:
    """Downgrade schema.

    The index can't come back while an account has one subnet twice, and which
    of the two networks should go is not for a migration to choose: it stops
    before it changes anything."""
    twice = op.get_bind().execute(text(
        f"SELECT COUNT(*) FROM (SELECT 1 FROM network WHERE {_WHERE} "
        "GROUP BY user_id, subnet HAVING COUNT(*) > 1) AS twice"
    )).scalar_one()
    if twice:
        raise RuntimeError(
            f"{twice} subnet(s) are recorded more than once in a personal workspace, which the previous "
            "version doesn't allow. Delete or change the repeated networks, then downgrade again."
        )
    op.create_index(
        _INDEX, 'network', ['user_id', 'subnet'], unique=True,
        sqlite_where=text(_WHERE), postgresql_where=text(_WHERE),
    )
