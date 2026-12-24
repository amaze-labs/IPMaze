"""public address 610: the public addresses of a site and of its lines

Before, a site had one `public_subnet` and an Internet line one
`public_address`. They become rows of `public_address`, one per IP or subnet:

- a line's address goes on that line;
- a site's goes on the one line whose address it equals (not repeated),
  holds or lies inside, else on the site;
- a subnet typed with a host part (`198.51.100.25/30`) is two rows, the subnet
  and the IP; what isn't an address is kept as it was typed.

During a rolling update the version before still works on this schema, so for
one release the two columns stay, with their values: it reads and exports them
as before. A CHECK against a copy (`..._was`) freezes them, so a change it makes
there fails instead of being lost. It doesn't know the new table either: on
PostgreSQL triggers carry over what it does around it, a workspace converted or
an account deleted (on SQLite two versions never run at once). The next release
drops the columns, the copies, the triggers and the names in `alembic/env.py`.

Revision ID: f2a8c6e0b471
Revises: e7c1b4d95a20
Create Date: 2026-12-23 18:00:00

"""
from collections import defaultdict
from ipaddress import ip_address, ip_network
from typing import Sequence, Union
from uuid import uuid4

from alembic import op
import sqlalchemy as sa

import db_types


# revision identifiers, used by Alembic.
revision: str = 'f2a8c6e0b471'
down_revision: Union[str, Sequence[str], None] = 'e7c1b4d95a20'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# This revision's columns, never the live model's (#547).
_OWNER = ('user_id', 'tenant_id', 'created_by_token_id')


def _table(name: str, *ids: str, text: Sequence[str] = (), times: Sequence[str] = ()):
    return sa.table(
        name,
        *(sa.column(c, sa.Uuid()) for c in ids),
        *(sa.column(c, sa.String()) for c in text),
        *(sa.column(c, db_types.UtcDateTime()) for c in times),
    )


site = _table('site', 'id', *_OWNER, text=['public_subnet'], times=['updated_at'])
uplink = _table('uplink', 'id', 'port_id', 'interface_id', *_OWNER, text=['public_address'], times=['updated_at'])
public_address = _table(
    'public_address', 'id', 'site_id', 'uplink_id', 'interface_id', 'vip_id', *_OWNER,
    text=['address', 'description'], times=['created_at', 'updated_at'],
)
appliance_port = _table('appliance_port', 'id', 'appliance_id')
network_appliance = _table('network_appliance', 'id', 'site_id')
interface = _table('interface', 'id', 'host_id', 'network_id')
network = _table('network', 'id', 'site_id', text=['kind'])
overlay = _table('overlay', 'id', 'network_id')

RETIRED = (
    (uplink, 'public_address', 'ck_uplink_public_address_retired'),
    (site, 'public_subnet', 'ck_site_public_subnet_retired'),
)

# What the version before does around a table it doesn't know (PostgreSQL).
FOLLOW = (
    """CREATE FUNCTION public_address_follow_owner() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
        UPDATE public_address
        SET user_id = NEW.user_id, tenant_id = NEW.tenant_id,
            created_by_token_id = CASE WHEN NEW.tenant_id IS NOT NULL THEN created_by_token_id END
        WHERE NEW.id IN (site_id, uplink_id);
        RETURN NULL;
    END $$""",
    """CREATE FUNCTION public_address_outlive_user() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
        UPDATE public_address SET user_id = NULL WHERE user_id = OLD.id AND tenant_id IS NOT NULL;
        RETURN OLD;
    END $$""",
    *(f"""CREATE TRIGGER public_address_follow_owner AFTER UPDATE OF tenant_id ON {table}
    FOR EACH ROW WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id)
    EXECUTE FUNCTION public_address_follow_owner()""" for table in ('site', 'uplink')),
    """CREATE TRIGGER public_address_outlive_user BEFORE DELETE ON "user"
    FOR EACH ROW EXECUTE FUNCTION public_address_outlive_user()""",
)


def split_value(value: str) -> list[str]:
    """What a value typed before stands for (`split_public_address` of the
    app, compared with it by `tests/test_public_addresses.py`)."""
    value = value.strip()
    try:
        if '/' not in value:
            return [str(ip_address(value))]
        net = ip_network(value, strict=False)
        ip = ip_address(value.split('/', 1)[0])
    except ValueError:
        return [value] if value else []
    if net.prefixlen == net.max_prefixlen:
        return [str(ip)]
    return [str(net)] if ip == net.network_address else [str(net), str(ip)]


def _touches(a: str, b: str) -> bool:
    """One is the other, holds it or lies inside it."""
    if a == b:
        return True
    try:
        x, y = ip_network(a), ip_network(b)
    except ValueError:
        return False
    return x.version == y.version and (x.subnet_of(y) or y.subnet_of(x))


def place(values: list[str], lines: list[tuple]):
    """The one line a site's value belongs to, None = the site itself.
    `lines` are (line, address) pairs."""
    found = {line for line, own in lines if any(_touches(v, own) for v in values)}
    return next(iter(found)) if len(found) == 1 else None


def _site_of_lines(bind) -> dict:
    """Each line's site: its appliance's; on a router host, its interface's
    network's, else the single one the host's networks are at (a mesh range
    is at none)."""
    out = dict(bind.execute(
        sa.select(uplink.c.id, network_appliance.c.site_id)
        .join(appliance_port, appliance_port.c.id == uplink.c.port_id)
        .join(network_appliance, network_appliance.c.id == appliance_port.c.appliance_id)
    ).all())
    on_hosts = bind.execute(
        sa.select(uplink.c.id, interface.c.host_id, interface.c.network_id)
        .join(interface, interface.c.id == uplink.c.interface_id)
    ).all()
    if on_hosts:
        meshes = sa.select(overlay.c.network_id).where(overlay.c.network_id.is_not(None))
        sites, at = defaultdict(set), {}
        for host_id, network_id, site_id in bind.execute(
            sa.select(interface.c.host_id, network.c.id, network.c.site_id)
            .join(network, network.c.id == interface.c.network_id)
            .where(network.c.kind != 'mesh', network.c.id.not_in(meshes))
        ):
            sites[host_id].add(site_id)
            at[network_id] = site_id
        for line, host_id, network_id in on_hosts:
            single = next(iter(sites[host_id])) if len(sites[host_id]) == 1 else None
            out[line] = at.get(network_id) or single
    return out


def _move_values(bind) -> None:
    rows, wanted = [], []

    def add(owner, address: str, **where) -> None:
        # Nobody recorded when it was typed: at the latest, at the last write.
        rows.append({
            'id': uuid4(), 'address': address, 'description': None, 'site_id': None, 'uplink_id': None,
            'interface_id': None, 'vip_id': None, **{c: getattr(owner, c) for c in _OWNER},
            'created_at': owner.updated_at, 'updated_at': owner.updated_at, **where,
        })

    line_site = _site_of_lines(bind)
    lines_at = defaultdict(list)
    for u in bind.execute(sa.select(uplink).where(uplink.c.public_address.is_not(None))).all():
        for address in split_value(u.public_address):
            add(u, address, uplink_id=u.id)
            wanted.append((('line', u.id), address))
            if line_site.get(u.id) is not None:
                lines_at[line_site[u.id]].append((u.id, address))
    for s in bind.execute(sa.select(site).where(site.c.public_subnet.is_not(None))).all():
        values = split_value(s.public_subnet)
        line = place(values, lines_at[s.id])
        there = {address for _, address in lines_at[s.id]}
        for address in values:
            wanted.append((('site', s.id), address))
            if address not in there:
                add(s, address, **({'uplink_id': line} if line else {'site_id': s.id}))
    if rows:
        op.bulk_insert(public_address, rows)

    # Read back before the old values go: each one must be there.
    found = set()
    for row in bind.execute(sa.select(public_address)).all():
        if row.uplink_id is not None:
            found.add((('line', row.uplink_id), row.address))
            found.add((('site', line_site.get(row.uplink_id)), row.address))
        else:
            found.add((('site', row.site_id), row.address))
    lost = [key for key in wanted if key not in found]
    if lost:
        raise RuntimeError(f'{len(lost)} public addresses were not carried over: nothing was changed')


def _subnet(value: str):
    try:
        return ip_network(value) if '/' in value else None
    except ValueError:
        return None


def _cells(addresses: list[str]) -> list[tuple]:
    """The fewest old values that say all of `addresses`, the widest subnet
    first: (subnet, an IP in it or None), then (what is left, None). The
    narrowest subnet takes its IP first, so a wider one still finds another."""
    nets = [net for net in map(_subnet, addresses) if net is not None]
    rest, cells = [a for a in addresses if _subnet(a) is None], []
    for net in sorted(nets, key=lambda n: n.prefixlen, reverse=True):
        # With the subnet's first address the pair would read as the subnet alone.
        ip = next((a for a in rest if a != str(net.network_address) and _touches(str(net), a)), None)
        if ip is not None:
            rest.remove(ip)
        cells.insert(0, (str(net), ip))
    return cells + [(a, None) for a in rest]


def _old_values(bind) -> dict:
    """The one value each old column takes back, by (table, row id). What the
    two columns could say before the upgrade always fits."""
    own = defaultdict(list)
    for row in sorted(bind.execute(sa.select(public_address)).all(), key=lambda r: (r.created_at, r.address)):
        own[(uplink, row.uplink_id) if row.uplink_id is not None else (site, row.site_id)].append(row.address)
    cells = {key: _cells(addresses) for key, addresses in own.items()}
    out, line_site = {key: found[0] for key, found in cells.items()}, _site_of_lines(bind)
    # A site with no address of its own takes the first value of a line that
    # has two, or else the subnet of one that has a subnet and an IP.
    lines = [(key, found) for key, found in cells.items() if key[0] is uplink and line_site.get(key[1])]
    for key, found in sorted(lines, key=lambda line: len(line[1]) < 2):
        at = (site, line_site[key[1]])
        if at in out:
            continue
        if len(found) > 1:
            out[at], out[key] = found[:2]
        elif found[0][1] is not None:
            net, ip = found[0]
            out[at], out[key] = (net, None), (ip, None)
    return {key: net if ip is None else f"{ip}/{net.split('/')[1]}" for key, (net, ip) in out.items()}


def upgrade() -> None:
    """Upgrade schema."""
    bind = op.get_bind()
    if bind.dialect.name == 'postgresql':
        # Nobody writes an old value after it is read. What follows on the two
        # tables takes the same lock.
        op.execute('LOCK TABLE site, uplink IN ACCESS EXCLUSIVE MODE')
    op.create_table(
        'public_address',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('address', sa.String(length=49), nullable=False),
        sa.Column('description', sa.String(length=500), nullable=True),
        sa.Column('site_id', sa.Uuid(), nullable=True),
        sa.Column('uplink_id', sa.Uuid(), nullable=True),
        sa.Column('interface_id', sa.Uuid(), nullable=True),
        sa.Column('vip_id', sa.Uuid(), nullable=True),
        sa.Column('user_id', sa.Uuid(), nullable=True),
        sa.Column('tenant_id', sa.Uuid(), nullable=True),
        sa.Column('created_by_token_id', sa.Uuid(), nullable=True),
        sa.Column('created_at', db_types.UtcDateTime(), nullable=False),
        sa.Column('updated_at', db_types.UtcDateTime(), nullable=False),
        sa.CheckConstraint('(site_id IS NULL) <> (uplink_id IS NULL)', name='ck_public_address_site_or_uplink'),
        sa.CheckConstraint('interface_id IS NULL OR vip_id IS NULL', name='ck_public_address_one_holder'),
        sa.ForeignKeyConstraint(['site_id'], ['site.id'], name='fk_public_address_site_id_site', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['uplink_id'], ['uplink.id'], name='fk_public_address_uplink_id_uplink', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['interface_id'], ['interface.id'], name='fk_public_address_interface_id_interface', ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['vip_id'], ['vip.id'], name='fk_public_address_vip_id_vip', ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['user_id'], ['user.id'], name='fk_public_address_user_id_user', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenant.id'], name='fk_public_address_tenant_id_tenant', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['created_by_token_id'], ['tenant_token.id'], name='fk_public_address_created_by_token_id_tenant_token', ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    with op.batch_alter_table('public_address', schema=None) as batch_op:
        for column in ('site_id', 'uplink_id', 'interface_id', 'vip_id', 'user_id', 'tenant_id', 'created_by_token_id'):
            batch_op.create_index(batch_op.f(f'ix_public_address_{column}'), [column], unique=False)

    _move_values(bind)

    for table, column, check in RETIRED:
        with op.batch_alter_table(table.name, schema=None) as batch_op:
            batch_op.add_column(sa.Column(f'{column}_was', sa.String(length=49), nullable=True))
        op.execute(f'UPDATE {table.name} SET {column}_was = {column}')
        with op.batch_alter_table(table.name, schema=None) as batch_op:
            batch_op.create_check_constraint(check, f"coalesce({column}, '') = coalesce({column}_was, '')")
    if bind.dialect.name == 'postgresql':
        for statement in FOLLOW:
            op.execute(statement)


def downgrade() -> None:
    """Downgrade schema. What the upgrade moved goes back into the old columns
    (`_old_values`). What doesn't fit there is lost: a line's third value, a
    site's second, the machines that have them, the notes."""
    bind = op.get_bind()
    if bind.dialect.name == 'postgresql':
        op.execute('DROP FUNCTION public_address_follow_owner, public_address_outlive_user CASCADE')
    values = _old_values(bind)
    for table, column, check in RETIRED:
        with op.batch_alter_table(table.name, schema=None) as batch_op:
            batch_op.drop_constraint(check, type_='check')
            batch_op.drop_column(f'{column}_was')
        op.execute(table.update().values({column: None}))
        for (at, row_id), value in values.items():
            if at is table:
                op.execute(table.update().where(table.c.id == row_id).values({column: value}))
    op.drop_table('public_address')
