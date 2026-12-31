"""access to a tenant kept to some sites (#742)

Revision ID: c7f3a9e1d468
Revises: c4e19a7d3b62
Create Date: 2026-12-31 00:10:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'c7f3a9e1d468'
down_revision: Union[str, Sequence[str], None] = 'c4e19a7d3b62'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Who can be kept to some sites, and the column that names them beside a site.
_KEPT = (
    ('tenant_membership', 'membership_id'),
    ('tenant_invitation', 'invitation_id'),
    ('tenant_token', 'token_id'),
)


def upgrade() -> None:
    """Upgrade schema."""
    if op.get_bind().dialect.name == 'postgresql':
        # Every lock before the first change: the version before is serving.
        # `site` is only referenced, and stays readable.
        op.execute('LOCK TABLE tenant_membership, tenant_invitation, tenant_token IN ACCESS EXCLUSIVE MODE')
        op.execute('LOCK TABLE site IN SHARE ROW EXCLUSIVE MODE')

    # Whoever is there, or invited, sees everything, as before.
    for table, _ in _KEPT:
        with op.batch_alter_table(table, schema=None) as batch_op:
            batch_op.add_column(sa.Column('sites_only', sa.Boolean(), server_default='0', nullable=False))
            batch_op.add_column(sa.Column('wifi_passwords', sa.Boolean(), server_default='0', nullable=False))

    for table, owner in _KEPT:
        name = f'{table}_site'
        op.create_table(
            name,
            sa.Column(owner, sa.Uuid(), nullable=False),
            sa.Column('site_id', sa.Uuid(), nullable=False),
            sa.ForeignKeyConstraint([owner], [f'{table}.id'], name=f'fk_{name}_{owner}_{table}', ondelete='CASCADE'),
            sa.ForeignKeyConstraint(['site_id'], ['site.id'], name=f'fk_{name}_site_id_site', ondelete='CASCADE'),
            sa.PrimaryKeyConstraint(owner, 'site_id'),
        )
        with op.batch_alter_table(name, schema=None) as batch_op:
            batch_op.create_index(batch_op.f(f'ix_{name}_site_id'), ['site_id'], unique=False)


def downgrade() -> None:
    """Downgrade schema.

    The version before would show the whole tenant to whoever is kept to some
    sites. So those viewers and managers are REMOVED from it, and the
    invitations and service tokens kept to some sites are deleted: invite them
    and make the tokens again. What they made stays. Everybody else stays; an
    admin always saw everything."""
    # No foreign key acts while SQLite migrates (alembic/env.py): what follows
    # a deleted row is said here.
    op.execute("""
        DELETE FROM user_api_token_workspace WHERE membership_id IN (
            SELECT id FROM tenant_membership WHERE sites_only AND role <> 'admin')
    """)
    op.execute("DELETE FROM tenant_membership WHERE sites_only AND role <> 'admin'")
    op.execute("DELETE FROM tenant_invitation WHERE sites_only")
    # Their default workspace: Personal, or who has none their oldest tenant.
    op.execute("""
        UPDATE "user" SET default_tenant_id = CASE WHEN personal_workspace IS FALSE THEN (
            SELECT m.tenant_id FROM tenant_membership m WHERE m.user_id = "user".id
            ORDER BY m.created_at, m.id LIMIT 1) END
        WHERE default_tenant_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM tenant_membership m
            WHERE m.user_id = "user".id AND m.tenant_id = "user".default_tenant_id)
    """)
    inspector = sa.inspect(op.get_bind())
    for table in sorted(inspector.get_table_names()):
        for fk in inspector.get_foreign_keys(table):
            if fk['referred_table'] == 'tenant_token' and fk['options'].get('ondelete') == 'SET NULL':
                column = fk['constrained_columns'][0]
                op.execute(f"""
                    UPDATE "{table}" SET {column} = NULL
                    WHERE {column} IN (SELECT id FROM tenant_token WHERE sites_only)
                """)
    op.execute("""
        DELETE FROM token_address WHERE tenant_token_id IN (SELECT id FROM tenant_token WHERE sites_only)
    """)
    op.execute("DELETE FROM tenant_token WHERE sites_only")

    for table, _ in _KEPT:
        with op.batch_alter_table(f'{table}_site', schema=None) as batch_op:
            batch_op.drop_index(batch_op.f(f'ix_{table}_site_site_id'))
        op.drop_table(f'{table}_site')

    for table, _ in _KEPT:
        with op.batch_alter_table(table, schema=None) as batch_op:
            batch_op.drop_column('wifi_passwords')
            batch_op.drop_column('sites_only')
