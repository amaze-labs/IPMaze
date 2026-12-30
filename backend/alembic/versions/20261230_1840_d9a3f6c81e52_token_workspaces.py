"""personal tokens kept to some workspaces (#741)

Revision ID: d9a3f6c81e52
Revises: c4e1a9d7b360
Create Date: 2026-12-30 18:40:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'd9a3f6c81e52'
down_revision: Union[str, Sequence[str], None] = 'c4e1a9d7b360'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    if op.get_bind().dialect.name == 'postgresql':
        # Every lock before the first change: the version before is serving.
        op.execute('LOCK TABLE tenant_membership IN SHARE ROW EXCLUSIVE MODE')
        op.execute('LOCK TABLE user_api_token IN ACCESS EXCLUSIVE MODE')

    # The tokens there work in every workspace, as before.
    with op.batch_alter_table('user_api_token', schema=None) as batch_op:
        batch_op.add_column(sa.Column('kept', sa.Boolean(), server_default='0', nullable=False))
        batch_op.add_column(sa.Column('in_personal', sa.Boolean(), server_default='0', nullable=False))

    op.create_table(
        'user_api_token_workspace',
        sa.Column('token_id', sa.Uuid(), nullable=False),
        sa.Column('membership_id', sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(['token_id'], ['user_api_token.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['membership_id'], ['tenant_membership.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('token_id', 'membership_id'),
    )
    with op.batch_alter_table('user_api_token_workspace', schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f('ix_user_api_token_workspace_membership_id'), ['membership_id'], unique=False
        )


def downgrade() -> None:
    """Downgrade schema."""
    # In the version before a token kept to one workspace would work in all of
    # them: it stops working instead (no value hashes to this).
    op.execute("UPDATE user_api_token SET token_hash = 'kept-' || id WHERE kept")

    with op.batch_alter_table('user_api_token_workspace', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_user_api_token_workspace_membership_id'))
    op.drop_table('user_api_token_workspace')

    with op.batch_alter_table('user_api_token', schema=None) as batch_op:
        batch_op.drop_column('in_personal')
        batch_op.drop_column('kept')
