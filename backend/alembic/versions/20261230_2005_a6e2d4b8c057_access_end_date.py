"""access to a tenant that ends on a date (#742)

Revision ID: a6e2d4b8c057
Revises: d9a3f6c81e52
Create Date: 2026-12-30 20:05:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

import db_types


# revision identifiers, used by Alembic.
revision: str = 'a6e2d4b8c057'
down_revision: Union[str, Sequence[str], None] = 'd9a3f6c81e52'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    if op.get_bind().dialect.name == 'postgresql':
        # Every lock before the first change: the version before is serving.
        op.execute('LOCK TABLE tenant_membership, tenant_invitation IN ACCESS EXCLUSIVE MODE')

    # Who is there, or invited, has no end date, as before.
    with op.batch_alter_table('tenant_membership', schema=None) as batch_op:
        batch_op.add_column(sa.Column('access_ends_at', db_types.UtcDateTime(), nullable=True))

    with op.batch_alter_table('tenant_invitation', schema=None) as batch_op:
        batch_op.add_column(sa.Column('access_ends_at', db_types.UtcDateTime(), nullable=True))


def downgrade() -> None:
    """Downgrade schema.

    The version before would give an access that ends for ever. So the viewers
    and managers whose access has an end date, still to come or not, are
    REMOVED from the tenant, and the invitations with one are deleted: invite
    them again. Everybody else stays; an admin's access never ends."""
    # No foreign key acts while SQLite migrates (alembic/env.py): what follows
    # a membership is said here.
    op.execute("""
        DELETE FROM user_api_token_workspace WHERE membership_id IN (
            SELECT id FROM tenant_membership WHERE access_ends_at IS NOT NULL AND role <> 'admin')
    """)
    op.execute("DELETE FROM tenant_membership WHERE access_ends_at IS NOT NULL AND role <> 'admin'")
    op.execute("DELETE FROM tenant_invitation WHERE access_ends_at IS NOT NULL")
    # Their default workspace: Personal, or who has none their oldest tenant.
    op.execute("""
        UPDATE "user" SET default_tenant_id = CASE WHEN personal_workspace IS FALSE THEN (
            SELECT m.tenant_id FROM tenant_membership m WHERE m.user_id = "user".id
            ORDER BY m.created_at, m.id LIMIT 1) END
        WHERE default_tenant_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM tenant_membership m
            WHERE m.user_id = "user".id AND m.tenant_id = "user".default_tenant_id)
    """)

    with op.batch_alter_table('tenant_invitation', schema=None) as batch_op:
        batch_op.drop_column('access_ends_at')

    with op.batch_alter_table('tenant_membership', schema=None) as batch_op:
        batch_op.drop_column('access_ends_at')
