from uuid import UUID

from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import Session, select

from models import Wifi, WifiCreate, WifiRead, WifiUpdate
from dependencies import get_session, verify_jwt, get_context, require_write, RequestContext
from routers._scope import scope_list, scoped_get

router = APIRouter(dependencies=[Depends(verify_jwt)])


@router.post("/api/wifis", response_model=WifiRead, tags=["wifis"])
def create_wifi(
    wifi: WifiCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    db_wifi = Wifi(
        **wifi.model_dump(), user_id=ctx.user_id, tenant_id=ctx.tenant_id
    )
    session.add(db_wifi)
    session.commit()
    session.refresh(db_wifi)
    return db_wifi


@router.put("/api/wifis/{wifi_id}", response_model=WifiRead, tags=["wifis"])
def update_wifi(
    wifi_id: UUID,
    wifi: WifiUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    wifi_db = scoped_get(session, Wifi, wifi_id, ctx, "Wifi not found")

    for key, value in wifi.model_dump(exclude_unset=True).items():
        setattr(wifi_db, key, value)

    session.add(wifi_db)
    session.commit()
    session.refresh(wifi_db)
    return wifi_db


@router.get("/api/wifis", response_model=list[WifiRead], tags=["wifis"])
def read_wifis(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    statement = scope_list(select(Wifi), Wifi, ctx)
    return session.exec(statement).all()


@router.get("/api/wifis/{wifi_id}", response_model=WifiRead, tags=["wifis"])
def read_wifi(
    wifi_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return scoped_get(session, Wifi, wifi_id, ctx, "Wifi not found")


@router.delete("/api/wifis/{wifi_id}", tags=["wifis"])
def delete_wifi(
    wifi_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """DB-level FK action: any Network referencing this Wifi has its
    `wifi_id` reset to NULL. No 409 anymore."""
    require_write(ctx)
    wifi_db = scoped_get(session, Wifi, wifi_id, ctx, "Wifi not found")

    session.delete(wifi_db)
    session.commit()
    return {"detail": "Wifi deleted successfully"}
