from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import select, Session
from models import Wifi
from dependencies import get_session, verify_jwt

router = APIRouter()

@router.post("/api/wifis", response_model=Wifi, tags=["wifis"])
def create_wifis(wifi: Wifi, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Wifi:
    wifi.user_id = user_data['user_id']
    wifi.validate_ssid(wifi.ssid)
    wifi.validate_band(wifi.band)
    wifi.validate_security(wifi.security)
    session.add(wifi)
    session.commit()
    session.refresh(wifi)
    return wifi
    
@router.put("/api/wifis/{wifi_id}", response_model=Wifi, tags=["wifis"])
def update_wifis(wifi_id: int, wifi: Wifi, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Wifi:
    wifi_db = session.get(Wifi, wifi_id)
    if not wifi_db:
        raise HTTPException(status_code=404, detail="Wifi not found")
    if wifi_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    wifi_data = wifi.dict(exclude_unset=True)
    if "id" in wifi_data:
        wifi_data.pop("id")
    for key, value in wifi_data.items():
        setattr(wifi_db, key, value)
    wifi.validate_ssid(wifi.ssid)
    wifi.validate_band(wifi.band)
    wifi.validate_security(wifi.security)
    session.add(wifi_db)
    session.commit()
    session.refresh(wifi_db)
    return wifi_db

@router.get("/api/wifis", tags=["wifis"])
def read_wifis(session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> list[Wifi]:
    statement = select(Wifi).where(Wifi.user_id == user_data['user_id'])
    wifis_db = session.exec(statement).all()
    return wifis_db

@router.get("/api/wifis/{wifi_id}", tags=["wifis"])
def read_wifis(wifi_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Wifi:
    wifi_db = session.get(Wifi, wifi_id)
    if not wifi_db:
        raise HTTPException(status_code=404, detail="Wifi not found")
    if wifi_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    return wifi_db

@router.delete("/api/wifis/{wifi_id}", tags=["wifis"])
def delete_wifis(wifi_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> dict:
    wifi_db = session.get(Wifi, wifi_id)
    if not wifi_db:
        raise HTTPException(status_code=404, detail="Wifi not found")
    if wifi_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    session.delete(wifi_db)
    session.commit()
    return {"detail": "Wifi deleted successfully"}