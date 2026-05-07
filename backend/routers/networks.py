from uuid import UUID

from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import Session, select

from models import (
    Network,
    NetworkCreate,
    NetworkRead,
    NetworkUpdate,
    Site,
    Wifi,
    assert_network_coherent,
)
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])


def _check_site_ownership(session: Session, site_id: UUID, user_id: UUID):
    site_db = session.get(Site, site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if site_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")


def _check_wifi_ownership(session: Session, wifi_id: UUID, user_id: UUID):
    wifi_db = session.get(Wifi, wifi_id)
    if not wifi_db:
        raise HTTPException(status_code=404, detail="Wifi not found")
    if wifi_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")


@router.post("/api/networks", response_model=NetworkRead, tags=["networks"])
def create_network(
    network: NetworkCreate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_id = user_data["user_id"]
    _check_site_ownership(session, network.site_id, user_id)
    if network.wifi_id is not None:
        _check_wifi_ownership(session, network.wifi_id, user_id)

    db_network = Network(**network.model_dump(), user_id=user_id)
    session.add(db_network)
    session.commit()
    session.refresh(db_network)
    return db_network


@router.put("/api/networks/{network_id}", response_model=NetworkRead, tags=["networks"])
def update_network(
    network_id: UUID,
    network: NetworkUpdate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_id = user_data["user_id"]
    network_db = session.get(Network, network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")

    update_data = network.model_dump(exclude_unset=True)

    if "site_id" in update_data:
        _check_site_ownership(session, update_data["site_id"], user_id)
    if "wifi_id" in update_data and update_data["wifi_id"] is not None:
        _check_wifi_ownership(session, update_data["wifi_id"], user_id)

    # Re-run cross-field consistency on the merged values.
    final_subnet = update_data.get("subnet", network_db.subnet)
    final_dhcp_start = update_data.get("dhcp_start", network_db.dhcp_start)
    final_dhcp_end = update_data.get("dhcp_end", network_db.dhcp_end)
    final_gateway = update_data.get("gateway", network_db.gateway)
    try:
        assert_network_coherent(
            final_subnet, final_dhcp_start, final_dhcp_end, final_gateway
        )
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))

    for key, value in update_data.items():
        setattr(network_db, key, value)

    session.add(network_db)
    session.commit()
    session.refresh(network_db)
    return network_db


@router.get("/api/networks", response_model=list[NetworkRead], tags=["networks"])
def read_networks(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    statement = select(Network).where(Network.user_id == user_data["user_id"])
    return session.exec(statement).all()


@router.get("/api/networks/{network_id}", response_model=NetworkRead, tags=["networks"])
def read_network(
    network_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    network_db = session.get(Network, network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")
    return network_db


@router.delete("/api/networks/{network_id}", tags=["networks"])
def delete_network(
    network_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """DB-level cascade removes all child Interfaces."""
    network_db = session.get(Network, network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    session.delete(network_db)
    session.commit()
    return {"message": "Network deleted"}
