"""GET /api/metrics — the caller's scope in the Prometheus text format (#318).

Scoped exactly like every resource route (`get_context`): a scrape sees one
workspace, the one its credential names — a workspace's `ipmzt_` viewer
token, or a user's `ipmz_` token (personal scope, or `X-Tenant-ID`). No
global view and no metrics token of its own.

Nothing here is a new rule: the network numbers ARE `GET /api/networks/usage`
and the per-site counts and overlay route states ARE `GET /api/sites/overview`
(called, not re-derived), the latest speedtest is the sites router's own
lookup. A graph can't disagree with the page.

Every scrape builds its own `CollectorRegistry` — never the global one, which
would carry one caller's series into the next caller's scrape — and none of
prometheus_client's process / platform collectors: they would describe the
server to every workspace. Mounted only while METRICS_ENABLED (main.py).
"""

import os
from collections import Counter

from fastapi import APIRouter, Depends, Response
from prometheus_client import CollectorRegistry, Gauge, generate_latest
from prometheus_client.exposition import CONTENT_TYPE_PLAIN_0_0_4
from sqlmodel import Session, func, select

from dependencies import RequestContext, get_context, get_session
from models import NETWORK_KIND_MESH, Host, Network, NetworkAppliance, Site, Tenant, Vip
from routers._scope import scope_list
from routers.networks import read_networks_usage
from routers.site_overview import read_sites_overview
from routers.sites import _latest_speedtests_by_site

router = APIRouter()

APP_VERSION = os.getenv("APP_VERSION", "").strip()

OVERLAY_STATES = ("up", "degraded", "down")

NET_LABELS = ["workspace", "workspace_id", "network_id", "subnet", "vlan", "site", "site_id"]
SITE_LABELS = ["workspace", "workspace_id", "site", "site_id"]
ROUTE_LABELS = ["workspace", "workspace_id", "overlay", "overlay_id", "site", "site_id", "subnet"]


@router.get(
    "/api/metrics",
    response_class=Response,
    responses={200: {"content": {CONTENT_TYPE_PLAIN_0_0_4: {}}}},
    tags=["metrics"],
)
def read_metrics(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """The caller's workspace for a Prometheus scrape. Every series carries
    `workspace` (a shared workspace's name, `personal` otherwise) and
    `workspace_id` (empty for personal); a label with no value (a network
    with no VLAN, a host with no site) is an empty string."""
    reg = CollectorRegistry(auto_describe=True)

    def gauge(name, doc, labels):
        return Gauge(name, doc, labels, registry=reg)

    if ctx.tenant_id is None:
        ws = {"workspace": "personal", "workspace_id": ""}
    else:
        tenant = session.get(Tenant, ctx.tenant_id)
        ws = {"workspace": tenant.name if tenant else "", "workspace_id": str(ctx.tenant_id)}

    gauge("ipmaze_info", "IPMaze version.", ["version"]).labels(version=APP_VERSION).set(1)

    sites = {s.id: s for s in session.exec(scope_list(select(Site), Site, ctx)).all()}

    def site_labels(site_id):
        s = sites.get(site_id)
        return {**ws, "site": s.name if s else "", "site_id": str(site_id) if s else ""}

    # ---- networks: GET /api/networks/usage, row for row ----
    networks = {n.id: n for n in session.exec(scope_list(select(Network), Network, ctx)).all()}
    net_gauges = {
        field: gauge(f"ipmaze_network_{name}", doc, NET_LABELS)
        for field, name, doc in (
            ("usable", "usable_addresses", "Usable addresses (network and broadcast excluded)."),
            ("used", "used_addresses", "Addresses in use: static allocations plus DHCP leases (#163)."),
            ("free", "free_addresses", "Static addresses still free (what next-ip can hand out)."),
            ("dhcp_pool", "dhcp_pool_addresses", "Addresses in the DHCP pool."),
            ("dhcp_free", "dhcp_free_addresses", "DHCP leases still available."),
            ("full", "full", "1 when no static address and no lease is left."),
        )
    }
    for usage in read_networks_usage(session=session, ctx=ctx):
        net = networks[usage.network_id]
        if net.kind == NETWORK_KIND_MESH:
            # A mesh range is no site's address space: a /10 would swamp
            # every free-address panel (#343).
            continue
        labels = {
            **site_labels(net.site_id),
            "network_id": str(net.id),
            "subnet": net.subnet,
            "vlan": "" if net.vlan is None else str(net.vlan),
        }
        for field, g in net_gauges.items():
            g.labels(**labels).set(int(getattr(usage, field)))

    # ---- per-site counts and overlay routes: GET /api/sites/overview ----
    overview = read_sites_overview(site_id=None, session=session, ctx=ctx)
    hosts = gauge("ipmaze_hosts", "Hosts, by the site they derive (empty: none).", SITE_LABELS + ["kind"])
    placed: Counter = Counter()
    for row in overview:
        for kind in ("physical", "virtual"):
            n = getattr(row, kind)
            placed[kind] += n
            hosts.labels(**site_labels(row.site_id), kind=kind).set(n)
    totals = Counter(
        dict(session.exec(scope_list(select(Host.kind, func.count()), Host, ctx).group_by(Host.kind)).all())
    )
    for kind in ("physical", "virtual"):
        hosts.labels(**site_labels(None), kind=kind).set(totals[kind] - placed[kind])

    appliances = gauge("ipmaze_appliances", "Network appliances.", SITE_LABELS)
    for site_id, n in Counter(
        session.exec(scope_list(select(NetworkAppliance.site_id), NetworkAppliance, ctx)).all()
    ).items():
        appliances.labels(**site_labels(site_id)).set(n)

    vips = gauge("ipmaze_vips", "Virtual IPs, by their network's site.", SITE_LABELS)
    for site_id, n in Counter(
        networks[nid].site_id
        for nid in session.exec(scope_list(select(Vip.network_id), Vip, ctx)).all()
        if nid in networks
    ).items():
        vips.labels(**site_labels(site_id)).set(n)

    state = gauge(
        "ipmaze_overlay_route_state",
        "1 for the current state of an advertised subnet (up / degraded / down), 0 for the others (all 0 when untracked).",
        ROUTE_LABELS + ["state"],
    )
    redundant = gauge(
        "ipmaze_overlay_route_redundant", "1 when more than one router advertises the subnet.", ROUTE_LABELS
    )
    for row in overview:
        for r in row.overlay_routes:
            labels = {
                **site_labels(row.site_id),
                "overlay": r.overlay_name,
                "overlay_id": str(r.overlay_id),
                "subnet": r.subnet,
            }
            for s in OVERLAY_STATES:
                state.labels(**labels, state=s).set(1 if r.state == s else 0)
            redundant.labels(**labels).set(1 if r.redundant else 0)

    # ---- latest speedtest: only for sites that have one (#190) ----
    speed = {
        name: gauge(f"ipmaze_site_speedtest_{name}", doc, SITE_LABELS)
        for name, doc in (
            ("download_mbps", "Latest speedtest download, Mbit/s."),
            ("upload_mbps", "Latest speedtest upload, Mbit/s."),
            ("ping_ms", "Latest speedtest ping, ms."),
            ("timestamp_seconds", "When the latest speedtest ran, Unix time."),
        )
    }
    for site_id, st in _latest_speedtests_by_site(session, ctx, list(sites)).items():
        labels = site_labels(site_id)
        speed["download_mbps"].labels(**labels).set(st.download_mbps)
        speed["upload_mbps"].labels(**labels).set(st.upload_mbps)
        if st.ping_ms is not None:
            speed["ping_ms"].labels(**labels).set(st.ping_ms)
        speed["timestamp_seconds"].labels(**labels).set(st.measured_at.timestamp())

    return Response(generate_latest(reg), media_type=CONTENT_TYPE_PLAIN_0_0_4)
