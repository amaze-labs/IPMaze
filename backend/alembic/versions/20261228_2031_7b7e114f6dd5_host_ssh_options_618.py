"""host ssh options 618: what the host's block of the ssh_config file says

One nullable column, and every host starts with none.

Revision ID: 7b7e114f6dd5
Revises: 9e252afe01c4
Create Date: 2026-12-28 20:31:05.469665

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '7b7e114f6dd5'
down_revision: Union[str, Sequence[str], None] = '9e252afe01c4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('host', schema=None) as batch_op:
        batch_op.add_column(sa.Column('ssh_options', sa.Text(), nullable=True))


def downgrade() -> None:
    """Downgrade schema. The options are lost."""
    with op.batch_alter_table('host', schema=None) as batch_op:
        batch_op.drop_column('ssh_options')
