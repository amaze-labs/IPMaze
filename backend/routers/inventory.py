"""Derived, read-only inventories of the hosts carrying one label (#240):
an Ansible YAML inventory and an `ssh_config` include.

- The label is REQUIRED (exact name, like MAZEDNS_LABEL) and an unknown one
  is a 404, never an empty file: a cron `curl -f … > file` must not wipe a
  working config on a typo.
- A host is written by its FIRST static or DHCP-reserved (#607) address on a
  non-overlay network, in its own interface order (`first_own_address`, shared
  with the host overview's `ssh`). No such address: the host is left out.
- Its name is `dns_label` (MazeDNS's rule): a name that does not survive,
  or two hosts giving the same one, is listed in a `#` comment, never
  shortened or guessed.
- A host's SSH options (#618) go in the `ssh_config` only, checked again on
  the way out: one of them can run a command on the reader's computer.
"""

import re
import unicodedata
from collections import defaultdict
from typing import Optional

from fastapi import APIRouter, Depends, Query
from fastapi.responses import PlainTextResponse, Response
from sqlmodel import Session, select

from api_errors import api_error
from db_types import ids_in
from dependencies import RequestContext, get_context, get_session
from models import Cluster, Host, HostLabel, Interface, Label, Network, Overlay, Site
from routers._host_site import derive_host_sites, public_address_sites, settle_host_sites
from routers._mesh import site_excluded_network_ids
from routers._iface_order import first_own_address
from routers._scope import scope_list
from ssh_options import safe_ssh_option_lines
from token_limits import is_public

router = APIRouter(dependencies=[Depends(get_context)])

_LABEL_RE = re.compile(r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?$")
_LABEL_INVALID = re.compile(r"[^a-z0-9-]")
_GROUP_INVALID = re.compile(r"[^a-z0-9]+")


def _fold(name: str) -> str:
    folded = unicodedata.normalize("NFKD", name)
    return "".join(c for c in folded if not unicodedata.combining(c)).strip().lower()


def dns_label(name: str) -> Optional[str]:
    """`integrations/mazedns/mazedns_sync/naming.py` `dns_label`, kept in
    step: accents folded, lowercase, spaces / `_` → `-`, anything else
    outside `a-z 0-9 -` dropped. A dotted, empty or >63-char result is None."""
    if not name or "." in name:
        return None
    label = _LABEL_INVALID.sub("", _fold(name).replace(" ", "-").replace("_", "-")).strip("-")
    if not label or len(label) > 63 or not _LABEL_RE.match(label):
        return None
    return label


def group_name(prefix: str, name: str) -> Optional[str]:
    """An Ansible group: `<prefix>_` + the folded name, every run outside
    `a-z0-9` → `_`. None when nothing is left."""
    body = _GROUP_INVALID.sub("_", _fold(name)).strip("_")
    return f"{prefix}_{body}" if body else None


def _one_line(s: str) -> str:
    # A recorded name ends up in a `#` comment: a newline in it must not
    # break out of it, and YAML refuses a control character even there (#638).
    return " ".join("".join(c if c.isprintable() else " " for c in s).split())


def _collect(session: Session, ctx: RequestContext, label: str):
    lbl = session.exec(scope_list(select(Label), Label, ctx).where(Label.name == label)).first()
    if lbl is None:
        raise api_error("inventory_label_not_found", label=label)

    hosts = session.exec(
        scope_list(select(Host), Host, ctx)
        .join(HostLabel, HostLabel.host_id == Host.id)
        .where(HostLabel.label_id == lbl.id)
    ).all()
    host_ids = [h.id for h in hosts]
    ifaces = session.exec(
        scope_list(select(Interface), Interface, ctx).where(ids_in(session, Interface.host_id, host_ids))
    ).all() if host_ids else []
    networks = {n.id: n for n in session.exec(scope_list(select(Network), Network, ctx)).all()}
    overlay_nets = site_excluded_network_ids(
        networks.values(), session.exec(scope_list(select(Overlay), Overlay, ctx)).all()
    )
    site_of = settle_host_sites(
        session,
        derive_host_sites(ifaces, networks, overlay_nets, public_address_sites(session, ifaces)),
        [h.id for h in hosts],
    )

    ifaces_by_host = defaultdict(list)
    for i in ifaces:
        ifaces_by_host[i.host_id].append(i)

    hide_public = ctx.limits is not None and not ctx.limits.has("lines.public_addresses")
    skipped: list[str] = []
    by_name: dict[str, list[tuple[Host, str]]] = defaultdict(list)
    for h in hosts:
        ip = first_own_address(ifaces_by_host[h.id], networks, overlay_nets)
        if ip is None:
            continue  # no fixed address: not reachable by one, not listed
        if hide_public and is_public(ip):
            skipped.append(f'"{_one_line(h.hostname)}" (its address is public: this token doesn\'t read those)')
            continue
        name = dns_label(h.hostname)
        if name is None:
            skipped.append(f'"{_one_line(h.hostname)}" (not a usable name)')
            continue
        by_name[name].append((h, ip))
    rows = []
    for name, found in sorted(by_name.items()):
        if len(found) > 1:
            skipped.append(f"{name} ({len(found)} hosts give this name)")
            continue
        rows.append((name, *found[0]))
    return lbl, rows, skipped, site_of


def _header(kind: str, label: str, count: int, skipped: list[str]) -> list[str]:
    lines = [f'# {kind} from IPMaze, label "{_one_line(label)}" · {count} host{"" if count == 1 else "s"}']
    lines += [f"# skipped: {s}" for s in skipped]
    return lines


@router.get("/api/inventory/ssh-config", response_class=PlainTextResponse, tags=["inventory"])
def ssh_config(
    label: str = Query(..., min_length=1),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """`Host` / `HostName` per host carrying `label` with a static or DHCP-reserved address,
    then the host's `ssh_options`. Nothing unrecorded: what holds for every
    host goes in your own `Host *` after the `Include`."""
    _, rows, skipped, _ = _collect(session, ctx, label)
    blocks: list[str] = []
    # Said whether a host has some or not: that is hidden too.
    hide_options = ctx.limits is not None and not ctx.limits.has("hosts.ssh_options")
    for name, h, ip in rows:
        options, left_out = safe_ssh_option_lines(None if hide_options else h.ssh_options)
        if left_out:
            skipped.append(f"{name} (an SSH option that is not allowed)")
        blocks += ["", f"Host {name}", f"    HostName {ip}", *(f"    {o}" for o in options)]
    lines = _header("ssh_config", label, len(rows), skipped)
    if hide_options:
        lines.append("# the hosts' SSH options are left out: this token doesn't read them")
    lines += blocks
    return PlainTextResponse("\n".join(lines) + "\n")


@router.get(
    "/api/inventory/ansible",
    response_class=Response,
    responses={200: {"content": {"application/yaml": {}}}},
    tags=["inventory"],
)
def ansible_inventory(
    label: str = Query(..., min_length=1),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """YAML inventory of the hosts carrying `label` with a static or DHCP-reserved address,
    `ansible_host` set, grouped by site, cluster, the hosts' other labels,
    role and kind."""
    lbl, rows, skipped, site_of = _collect(session, ctx, label)
    sites = {s.id: s.name for s in session.exec(scope_list(select(Site), Site, ctx)).all()}
    clusters = {c.id: c.name for c in session.exec(scope_list(select(Cluster), Cluster, ctx)).all()}
    labels_of: dict = defaultdict(list)
    host_ids = [h.id for _, h, _ in rows]
    if host_ids:
        for hid, name in session.exec(
            scope_list(
                select(HostLabel.host_id, Label.name)
                .join(Label, Label.id == HostLabel.label_id)
                .where(ids_in(session, HostLabel.host_id, host_ids), Label.id != lbl.id),
                Label,
                ctx,
            )
        ).all():
            labels_of[hid].append(name)

    # Every source name a group comes from: two of them folding to one group
    # get none — merging would make a group nobody made.
    sources: dict[str, set] = defaultdict(set)
    members: dict[str, list[str]] = defaultdict(list)
    for name, h, _ip in rows:
        wanted = [
            ("site", sites.get(site_of.get(h.id))),
            ("cluster", clusters.get(h.cluster_id)),
            *(("label", n) for n in labels_of[h.id]),
            ("role", h.role),
            (None, h.kind),
        ]
        for prefix, src in wanted:
            if not src:
                continue
            g = group_name(prefix, src) if prefix else src
            if g is None:
                continue
            sources[g].add((prefix, src))
            members[g].append(name)
    for g in [g for g, s in sources.items() if len(s) > 1]:
        skipped.append(f"group {g} ({len(sources[g])} names fold to it)")
        del members[g]

    lines = _header("Ansible inventory", label, len(rows), skipped)
    lines += ["all:", "  hosts:" if rows else "  hosts: {}"]
    # Host names quoted: `123` or `yes` is a valid DNS label but not a YAML
    # string.
    lines += [f'    "{name}":\n      ansible_host: "{ip}"' for name, _h, ip in rows]
    if members:
        lines.append("  children:")
        for g in sorted(members):
            lines += [f"    {g}:", "      hosts:"] + [f'        "{n}":' for n in sorted(members[g])]
    return Response("\n".join(lines) + "\n", media_type="application/yaml")
