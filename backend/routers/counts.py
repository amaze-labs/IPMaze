"""GET /api/counts — how many of each collection the scope holds (#751).

The sidebar shows nine numbers on every page: the database counts them in one
statement, instead of the browser downloading nine lists to measure them. Each
number is the length of what its list answers to the same caller, so an access
kept to some sites (#742) counts what it sees: the filter is on the session and
reaches the subqueries too (`tests/test_counts.py`).
"""

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlmodel import Session, func, select

from dependencies import RequestContext, get_context, get_session
from models import NETWORK_KIND_MESH, Cluster, Host, InLineDevice, Label, Network, NetworkAppliance, Site, Vip, Wifi
from routers._scope import scope_list

router = APIRouter()

COUNTED = {
    "sites": Site, "networks": Network, "hosts": Host, "appliances": NetworkAppliance,
    "vips": Vip, "clusters": Cluster, "wifis": Wifi, "labels": Label, "in_line_devices": InLineDevice,
}


class Counts(BaseModel):
    sites: int
    networks: int
    hosts: int
    appliances: int
    vips: int
    clusters: int
    wifis: int
    labels: int
    in_line_devices: int


@router.get("/api/counts", response_model=Counts, tags=["workspace"])
def read_counts(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """How many sites, networks, hosts, appliances, VIPs, clusters, Wi-Fis,
    labels and in-line devices the workspace holds. `networks` leaves out the ranges of the mesh
    VPNs (`kind` `mesh`), which `GET /api/networks` lists."""
    def count(model):
        stmt = scope_list(select(func.count()).select_from(model), model, ctx)
        return stmt.where(Network.kind != NETWORK_KIND_MESH) if model is Network else stmt

    row = session.exec(select(*(count(model).scalar_subquery().label(name) for name, model in COUNTED.items()))).one()
    return Counts(**row._mapping)
