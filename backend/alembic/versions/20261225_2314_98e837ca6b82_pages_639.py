"""pages 639: the workspace's documentation

A new table, and nothing else changes. During a rolling update the version
before doesn't know it: on PostgreSQL triggers carry the pages along when that
version converts a workspace or deletes an account, which would delete them or
leave them behind (on SQLite two versions never run at once). The next release
drops the triggers.

Revision ID: 98e837ca6b82
Revises: b99fb2d56fd9
Create Date: 2026-12-25 23:14:48.108810

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

import db_types


# revision identifiers, used by Alembic.
revision: str = '98e837ca6b82'
down_revision: Union[str, Sequence[str], None] = 'b99fb2d56fd9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# A workspace being converted is seen on the rows that move: a page has no
# parent to follow, so any of these says it.
MOVED = ('site', 'host', 'label', 'wifi', 'cluster', 'overlay')

FOLLOW = (
    """CREATE FUNCTION page_follow_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
        IF NEW.tenant_id IS NULL THEN
            UPDATE page SET tenant_id = NULL, user_id = NEW.user_id, created_by_token_id = NULL
            WHERE tenant_id = OLD.tenant_id;
        ELSIF OLD.tenant_id IS NULL THEN
            UPDATE page SET tenant_id = NEW.tenant_id WHERE tenant_id IS NULL AND user_id = NEW.user_id;
        END IF;
        RETURN NULL;
    END $$""",
    """CREATE FUNCTION page_outlive_user() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
        UPDATE page SET user_id = NULL WHERE user_id = OLD.id AND tenant_id IS NOT NULL;
        RETURN OLD;
    END $$""",
    *(f"""CREATE TRIGGER page_follow_workspace AFTER UPDATE OF tenant_id ON {table}
    FOR EACH ROW WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id)
    EXECUTE FUNCTION page_follow_workspace()""" for table in MOVED),
    """CREATE TRIGGER page_outlive_user BEFORE DELETE ON "user"
    FOR EACH ROW EXECUTE FUNCTION page_outlive_user()""",
)


def upgrade() -> None:
    """Upgrade schema."""
    postgresql = op.get_bind().dialect.name == 'postgresql'
    if postgresql:
        # What a foreign key and a trigger take, all at once and first.
        op.execute(
            f'LOCK TABLE "user", tenant, tenant_token, {", ".join(MOVED)} IN SHARE ROW EXCLUSIVE MODE'
        )
    op.create_table(
        'page',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('title', sa.String(length=120), nullable=False),
        sa.Column('body', sa.Text(), nullable=False),
        sa.Column('revision', sa.Integer(), nullable=False),
        sa.Column('updated_by_user_id', sa.Uuid(), nullable=True),
        sa.Column('user_id', sa.Uuid(), nullable=True),
        sa.Column('tenant_id', sa.Uuid(), nullable=True),
        sa.Column('created_by_token_id', sa.Uuid(), nullable=True),
        sa.Column('created_at', db_types.UtcDateTime(), nullable=False),
        sa.Column('updated_at', db_types.UtcDateTime(), nullable=False),
        sa.ForeignKeyConstraint(['updated_by_user_id'], ['user.id'], name='fk_page_updated_by_user_id_user', ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['user_id'], ['user.id'], name='fk_page_user_id_user', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenant.id'], name='fk_page_tenant_id_tenant', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['created_by_token_id'], ['tenant_token.id'], name='fk_page_created_by_token_id_tenant_token', ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    with op.batch_alter_table('page', schema=None) as batch_op:
        for column in ('updated_by_user_id', 'user_id', 'tenant_id', 'created_by_token_id'):
            batch_op.create_index(batch_op.f(f'ix_page_{column}'), [column], unique=False)
    if postgresql:
        for statement in FOLLOW:
            op.execute(statement)


def downgrade() -> None:
    """Downgrade schema. The pages are lost."""
    if op.get_bind().dialect.name == 'postgresql':
        op.execute('DROP FUNCTION page_follow_workspace, page_outlive_user CASCADE')
    op.drop_table('page')
