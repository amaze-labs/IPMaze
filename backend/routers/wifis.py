from uuid import UUID

from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import Session, select

from models import Wifi, WifiCreate, WifiRead, WifiUpdate
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])


@router.post("/api/wifis", response_model=WifiRead, tags=["wifis"])
def create_wifi(
    wifi: WifiCreate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    db_wifi = Wifi(**wifi.model_dump(), user_id=user_data["user_id"])
    session.add(db_wifi)
    session.commit()
    session.refresh(db_wifi)
    return db_wifi


@router.put("/api/wifis/{wifi_id}", response_model=WifiRead, tags=["wifis"])
def update_wifi(
    wifi_id: UUID,
    wifi: WifiUpdate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    wifi_db = session.get(Wifi, wifi_id)
    if not wifi_db:
        raise HTTPException(status_code=404, detail="Wifi not found")
    if wifi_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    for key, value in wifi.model_dump(exclude_unset=True).items():
        setattr(wifi_db, key, value)

    session.add(wifi_db)
    session.commit()
    session.refresh(wifi_db)
    return wifi_db


@router.get("/api/wifis", response_model=list[WifiRead], tags=["wifis"])
def read_wifis(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    statement = select(Wifi).where(Wifi.user_id == user_data["user_id"])
    return session.exec(statement).all()


@router.get("/api/wifis/{wifi_id}", response_model=WifiRead, tags=["wifis"])
def read_wifi(
    wifi_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    wifi_db = session.get(Wifi, wifi_id)
    if not wifi_db:
        raise HTTPException(status_code=404, detail="Wifi not found")
    if wifi_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")
    return wifi_db


@router.delete("/api/wifis/{wifi_id}", tags=["wifis"])
def delete_wifi(
    wifi_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """DB-level FK action: any Network referencing this Wifi has its
    `wifi_id` reset to NULL. No 409 anymore."""
    wifi_db = session.get(Wifi, wifi_id)
    if not wifi_db:
        raise HTTPException(status_code=404, detail="Wifi not found")
    if wifi_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    session.delete(wifi_db)
    session.commit()
    return {"detail": "Wifi deleted successfully"}
