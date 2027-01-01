"""an account may have no personal workspace

What the account chose (#735): true, false, or NULL while it has not chosen,
which only an account made from here on can be. Everybody who is here already
has a personal workspace, except who had hidden it and is in a tenant: hiding
it said the same thing. One that still holds data is there whatever this says
(`personal_workspace_exists`, `routers/_personal.py`).

`hide_personal_workspace` keeps its values and is read by nothing: the version
before still needs it during a rolling update. The accounts that version
creates meanwhile are NULL here, which works as it did there.

Revision ID: e7a4f71e00b2
Revises: 24a33255d725
Create Date: 2026-12-29 23:21:19.672519

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'e7a4f71e00b2'
down_revision: Union[str, Sequence[str], None] = '24a33255d725'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

user = sa.table(
    'user',
    sa.column('id', sa.Uuid()),
    sa.column('hide_personal_workspace', sa.Boolean()),
    sa.column('personal_workspace', sa.Boolean()),
)
membership = sa.table('tenant_membership', sa.column('user_id', sa.Uuid()))


def upgrade() -> None:
    """Upgrade schema."""
    # First, and it holds the table: nobody registers or joins between the two
    # updates.
    with op.batch_alter_table('user', schema=None) as batch_op:
        batch_op.add_column(sa.Column('personal_workspace', sa.Boolean(), nullable=True))
    in_a_tenant = sa.exists().where(membership.c.user_id == user.c.id)
    op.execute(user.update().values(personal_workspace=sa.true()))
    op.execute(
        user.update()
        .where(user.c.hide_personal_workspace.is_(sa.true()), in_a_tenant)
        .values(personal_workspace=sa.false())
    )


def downgrade() -> None:
    """Downgrade schema.

    Every account has a personal workspace again, hidden where it was before
    the upgrade."""
    with op.batch_alter_table('user', schema=None) as batch_op:
        batch_op.drop_column('personal_workspace')
