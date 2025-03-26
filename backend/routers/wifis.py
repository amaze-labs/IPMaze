from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import select, Session
from models import Wifi
from dependencies import get_session, verify_jwt

router = APIRouter()

# Endpoint to create a new Wifi entry
@router.post("/api/wifis", response_model=Wifi, tags=["wifis"])
def create_wifi(wifi: Wifi, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Wifi:
    # Assign the user ID from the JWT to the Wifi object
    wifi.user_id = user_data['user_id']
    
    # Validate Wifi properties
    wifi.validate_ssid(wifi.ssid)
    wifi.validate_band(wifi.band)
    wifi.validate_security(wifi.security)
    
    # Add and commit the new Wifi entry to the database
    session.add(wifi)
    session.commit()
    session.refresh(wifi)
    return wifi

# Endpoint to update an existing Wifi entry
@router.put("/api/wifis/{wifi_id}", response_model=Wifi, tags=["wifis"])
def update_wifi(wifi_id: int, wifi: Wifi, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Wifi:
    # Retrieve the Wifi entry by ID
    wifi_db = session.get(Wifi, wifi_id)
    if not wifi_db:
        raise HTTPException(status_code=404, detail="Wifi not found")
    
    # Ensure the user owns the Wifi entry
    if wifi_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Update the Wifi entry with new data
    wifi_data = wifi.dict(exclude_unset=True)
    if "id" in wifi_data:
        wifi_data.pop("id")
    for key, value in wifi_data.items():
        setattr(wifi_db, key, value)
    
    # Validate updated Wifi properties
    wifi.validate_ssid(wifi.ssid)
    wifi.validate_band(wifi.band)
    wifi.validate_security(wifi.security)
    
    # Commit changes to the database
    session.add(wifi_db)
    session.commit()
    session.refresh(wifi_db)
    return wifi_db

# Endpoint to retrieve all Wifi entries for the authenticated user
@router.get("/api/wifis", tags=["wifis"])
def read_wifis(session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> list[Wifi]:
    # Query Wifi entries belonging to the user
    statement = select(Wifi).where(Wifi.user_id == user_data['user_id'])
    wifis_db = session.exec(statement).all()
    return wifis_db

# Endpoint to retrieve a specific Wifi entry by ID
@router.get("/api/wifis/{wifi_id}", tags=["wifis"])
def read_wifi(wifi_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Wifi:
    # Retrieve the Wifi entry by ID
    wifi_db = session.get(Wifi, wifi_id)
    if not wifi_db:
        raise HTTPException(status_code=404, detail="Wifi not found")
    
    # Ensure the user owns the Wifi entry
    if wifi_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    return wifi_db

# Endpoint to delete a specific Wifi entry by ID
@router.delete("/api/wifis/{wifi_id}", tags=["wifis"])
def delete_wifi(wifi_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> dict:
    # Retrieve the Wifi entry by ID
    wifi_db = session.get(Wifi, wifi_id)
    if not wifi_db:
        raise HTTPException(status_code=404, detail="Wifi not found")
    
    # Ensure the user owns the Wifi entry
    if wifi_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Delete the Wifi entry from the database
    session.delete(wifi_db)
    session.commit()
    return {"detail": "Wifi deleted successfully"}