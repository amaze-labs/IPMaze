"""in-line devices 749: what a cable or an Internet line passes through

Two new tables, and nothing else changes. During a rolling update the version
before doesn't know them: on PostgreSQL triggers carry the devices along when
that version converts a workspace (a device follows its site) or deletes an
account. The steps hang from the cables and follow them by themselves. The
next release drops the triggers.

Revision ID: afd2b8622ab7
Revises: c7f3a9e1d468
Create Date: 2027-01-01 12:18:30.797246

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

import db_types


# revision identifiers, used by Alembic.
revision: str = 'afd2b8622ab7'
down_revision: Union[str, Sequence[str], None] = 'c7f3a9e1d468'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


FOLLOW = (
    """CREATE FUNCTION in_line_device_follow_site() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
        IF NEW.tenant_id IS NULL THEN
            UPDATE in_line_device SET tenant_id = NULL, user_id = NEW.user_id, created_by_token_id = NULL
            WHERE site_id = NEW.id;
        ELSE
            UPDATE in_line_device SET tenant_id = NEW.tenant_id WHERE site_id = NEW.id;
        END IF;
        RETURN NULL;
    END $$""",
    """CREATE FUNCTION in_line_device_outlive_user() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
        UPDATE in_line_device SET user_id = NULL WHERE user_id = OLD.id AND tenant_id IS NOT NULL;
        RETURN OLD;
    END $$""",
    """CREATE TRIGGER in_line_device_follow_site AFTER UPDATE OF tenant_id ON site
    FOR EACH ROW WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id)
    EXECUTE FUNCTION in_line_device_follow_site()""",
    """CREATE TRIGGER in_line_device_outlive_user BEFORE DELETE ON "user"
    FOR EACH ROW EXECUTE FUNCTION in_line_device_outlive_user()""",
)


def upgrade() -> None:
    """Upgrade schema."""
    postgresql = op.get_bind().dialect.name == 'postgresql'
    if postgresql:
        # What a foreign key and a trigger take, all at once and first.
        op.execute(
            'LOCK TABLE "user", tenant, tenant_token, site, appliance_link, host_link, uplink'
            ' IN SHARE ROW EXCLUSIVE MODE'
        )
    op.create_table(
        'in_line_device',
        sa.Column('kind', sa.String(length=16), nullable=False),
        sa.Column('name', sa.String(length=120), nullable=False),
        sa.Column('site_id', sa.Uuid(), nullable=False),
        sa.Column('model', sa.String(length=120), nullable=True),
        sa.Column('description', sa.String(length=500), nullable=True),
        sa.Column('positions', sa.Integer(), nullable=False),
        sa.Column('poe_standard', sa.String(length=8), nullable=True),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('user_id', sa.Uuid(), nullable=True),
        sa.Column('tenant_id', sa.Uuid(), nullable=True),
        sa.Column('created_by_token_id', sa.Uuid(), nullable=True),
        sa.Column('created_at', db_types.UtcDateTime(), nullable=False),
        sa.Column('updated_at', db_types.UtcDateTime(), nullable=False),
        sa.ForeignKeyConstraint(['created_by_token_id'], ['tenant_token.id'], name='fk_in_line_device_created_by_token_id_tenant_token', ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['site_id'], ['site.id'], name='fk_in_line_device_site_id_site', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenant.id'], name='fk_in_line_device_tenant_id_tenant', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['user_id'], ['user.id'], name='fk_in_line_device_user_id_user', ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id')
    )
    with op.batch_alter_table('in_line_device', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_in_line_device_created_by_token_id'), ['created_by_token_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_in_line_device_site_id'), ['site_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_in_line_device_tenant_id'), ['tenant_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_in_line_device_user_id'), ['user_id'], unique=False)
        batch_op.create_index('uq_in_line_device_personal_name', ['user_id', 'name'], unique=True, sqlite_where=sa.text('tenant_id IS NULL'), postgresql_where=sa.text('tenant_id IS NULL'))
        batch_op.create_index('uq_in_line_device_tenant_name', ['tenant_id', 'name'], unique=True, sqlite_where=sa.text('tenant_id IS NOT NULL'), postgresql_where=sa.text('tenant_id IS NOT NULL'))

    op.create_table(
        'in_line_step',
        sa.Column('device_id', sa.Uuid(), nullable=False),
        sa.Column('position', sa.Integer(), nullable=False),
        sa.Column('appliance_link_id', sa.Uuid(), nullable=True),
        sa.Column('host_link_id', sa.Uuid(), nullable=True),
        sa.Column('uplink_id', sa.Uuid(), nullable=True),
        sa.Column('step', sa.Integer(), nullable=False),
        sa.CheckConstraint('(CASE WHEN appliance_link_id IS NULL THEN 0 ELSE 1 END) + (CASE WHEN host_link_id IS NULL THEN 0 ELSE 1 END) + (CASE WHEN uplink_id IS NULL THEN 0 ELSE 1 END) = 1', name='ck_in_line_step_one_cable'),
        sa.ForeignKeyConstraint(['appliance_link_id'], ['appliance_link.id'], name='fk_in_line_step_appliance_link_id_appliance_link', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['device_id'], ['in_line_device.id'], name='fk_in_line_step_device_id_in_line_device', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['host_link_id'], ['host_link.id'], name='fk_in_line_step_host_link_id_host_link', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['uplink_id'], ['uplink.id'], name='fk_in_line_step_uplink_id_uplink', ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('device_id', 'position')
    )
    with op.batch_alter_table('in_line_step', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_in_line_step_appliance_link_id'), ['appliance_link_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_in_line_step_host_link_id'), ['host_link_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_in_line_step_uplink_id'), ['uplink_id'], unique=False)
    if postgresql:
        for statement in FOLLOW:
            op.execute(statement)


def downgrade() -> None:
    """Downgrade schema. The devices and the paths are lost; the cables stay."""
    if op.get_bind().dialect.name == 'postgresql':
        op.execute('DROP FUNCTION in_line_device_follow_site, in_line_device_outlive_user CASCADE')
    op.drop_table('in_line_step')
    op.drop_table('in_line_device')
