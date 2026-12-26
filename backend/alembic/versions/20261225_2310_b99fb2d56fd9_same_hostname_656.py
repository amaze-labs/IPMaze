"""same hostname 656: two hosts of one workspace may have the same hostname

Two unique indexes go, no row is touched. The version before, still serving on
this schema, just stops refusing the second one.

Revision ID: b99fb2d56fd9
Revises: 0006aa76b710
Create Date: 2026-12-25 23:10:00.000000

"""
from typing import Sequence, Union

from alembic import op
from sqlalchemy import text


# revision identifiers, used by Alembic.
revision: str = 'b99fb2d56fd9'
down_revision: Union[str, Sequence[str], None] = '0006aa76b710'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.drop_index('uq_host_personal_hostname', table_name='host')
    op.drop_index('uq_host_tenant_hostname', table_name='host')


def downgrade() -> None:
    """Downgrade schema. Fails while a hostname is there twice: which of the
    two to rename is not ours to choose."""
    for name, owner, scope in (
        ('uq_host_personal_hostname', 'user_id', 'tenant_id IS NULL'),
        ('uq_host_tenant_hostname', 'tenant_id', 'tenant_id IS NOT NULL'),
    ):
        op.create_index(name, 'host', [owner, 'hostname'], unique=True,
                        sqlite_where=text(scope), postgresql_where=text(scope))
