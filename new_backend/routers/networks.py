from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import select, Session
from models import Network, Site, Wifi
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])

@router.post("/api/networks", response_model=Network, tags=["networks"])
def create_network(network: Network, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Network:
    network.user_id = user_data['user_id']
    site_db = session.get(Site, network.site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if site_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    wifi_db = session.get(Wifi, network.wifi_id)
    if not wifi_db:
        raise HTTPException(status_code=404, detail="Wifi not found")
    if wifi_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    network.validate_subnet(network.subnet)
    network.validate_dhcp_range(network.dhcp_range)
    network.validate_validate_dhcp_dns(network.dhcp_dns)
    network.validate_vlan(network.vlan)
    session.add(network)
    session.commit()
    session.refresh(network)
    return network

@router.put("/api/networks/{network_id}", response_model=Network, tags=["networks"])
def update_network(network_id: int, network: Network, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Network:
    network_db = session.get(Network, network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    network_data = network.dict(exclude_unset=True)
    if "id" in network_data:
        network_data.pop("id")
    for key, value in network_data.items():
        setattr(network_db, key, value)
    site_db = session.get(Site, network.site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if site_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    wifi_db = session.get(Wifi, network.wifi_id)
    if not wifi_db:
        raise HTTPException(status_code=404, detail="Wifi not found")
    if wifi_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    network.validate_subnet(network.subnet)
    network.validate_dhcp_range(network.dhcp_range)
    network.validate_validate_dhcp_dns(network.dhcp_dns)
    network.validate_vlan(network.vlan)
    session.add(network_db)
    session.commit()
    session.refresh(network_db)
    return network_db

@router.get("/api/networks", tags=["networks"])
def read_networks(session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> list[Network]:
    statement = select(Network).where(Network.user_id == user_data['user_id'])
    networks_db = session.exec(statement).all()
    return networks_db

@router.get("/api/networks/{network_id}", tags=["networks"])
def read_network(network_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Network:
    network_db = session.get(Network, network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    return network_db

@router.delete("/api/networks/{network_id}", tags=["networks"])
def delete_network(network_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> dict:
    network_db = session.get(Network, network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    session.delete(network_db)
    session.commit()
    return {"message": "Network deleted"}