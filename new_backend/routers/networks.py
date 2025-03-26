from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import select, Session
from models import Network, Site, Wifi
from dependencies import get_session, verify_jwt

# Define a router for network-related endpoints, with JWT verification as a dependency
router = APIRouter(dependencies=[Depends(verify_jwt)])

# Endpoint to create a new network
@router.post("/api/networks", response_model=Network, tags=["networks"])
def create_network(network: Network, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Network:
    # Assign the user ID from the JWT to the network
    network.user_id = user_data['user_id']
    
    # Validate the associated site
    site_db = session.get(Site, network.site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if site_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Validate the associated WiFi
    wifi_db = session.get(Wifi, network.wifi_id)
    if not wifi_db:
        raise HTTPException(status_code=404, detail="Wifi not found")
    if wifi_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Validate network properties
    network.validate_subnet(network.subnet)
    network.validate_dhcp_range(network.dhcp_range)
    network.validate_validate_dhcp_dns(network.dhcp_dns)
    network.validate_vlan(network.vlan)
    
    # Save the network to the database
    session.add(network)
    session.commit()
    session.refresh(network)
    return network

# Endpoint to update an existing network
@router.put("/api/networks/{network_id}", response_model=Network, tags=["networks"])
def update_network(network_id: int, network: Network, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Network:
    # Fetch the network from the database
    network_db = session.get(Network, network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Update the network with new data
    network_data = network.dict(exclude_unset=True)
    if "id" in network_data:
        network_data.pop("id")
    for key, value in network_data.items():
        setattr(network_db, key, value)
    
    # Validate the associated site
    site_db = session.get(Site, network.site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if site_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Validate the associated WiFi
    wifi_db = session.get(Wifi, network.wifi_id)
    if not wifi_db:
        raise HTTPException(status_code=404, detail="Wifi not found")
    if wifi_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Validate network properties
    network.validate_subnet(network.subnet)
    network.validate_dhcp_range(network.dhcp_range)
    network.validate_validate_dhcp_dns(network.dhcp_dns)
    network.validate_vlan(network.vlan)
    
    # Save the updated network to the database
    session.add(network_db)
    session.commit()
    session.refresh(network_db)
    return network_db

# Endpoint to retrieve all networks for the authenticated user
@router.get("/api/networks", tags=["networks"])
def read_networks(session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> list[Network]:
    # Query networks belonging to the user
    statement = select(Network).where(Network.user_id == user_data['user_id'])
    networks_db = session.exec(statement).all()
    return networks_db

# Endpoint to retrieve a specific network by ID
@router.get("/api/networks/{network_id}", tags=["networks"])
def read_network(network_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Network:
    # Fetch the network from the database
    network_db = session.get(Network, network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    return network_db

# Endpoint to delete a network by ID
@router.delete("/api/networks/{network_id}", tags=["networks"])
def delete_network(network_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> dict:
    # Fetch the network from the database
    network_db = session.get(Network, network_id)
    if not network_db:
        raise HTTPException(status_code=404, detail="Network not found")
    if network_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Delete the network
    session.delete(network_db)
    session.commit()
    return {"message": "Network deleted"}