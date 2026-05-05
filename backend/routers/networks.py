from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import Session, select

from models import Network, NetworkCreate, NetworkRead, NetworkUpdate, Site, Wifi
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])


def _check_site_ownership(session: Session, site_id: int, user_id: int):
    site_db = session.get(Site, site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if site_db.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")


def _check_wifi_ownership(session: Session, wifi_id: int, user_id: int):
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
    _check_wifi_ownership(session, network.wifi_id, user_id)

    db_network = Network(**network.model_dump(), user_id=user_id)
    session.add(db_network)
    session.commit()
    session.refresh(db_network)
    return db_network


@router.put("/api/networks/{network_id}", response_model=NetworkRead, tags=["networks"])
def update_network(
    network_id: int,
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
    if "wifi_id" in update_data:
        _check_wifi_ownership(session, update_data["wifi_id"], user_id)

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
    network_id: int,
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
    network_id: int,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    network_db = session.get(Network, network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    session.delete(network_db)
    session.commit()
    return {"message": "Network deleted"}
