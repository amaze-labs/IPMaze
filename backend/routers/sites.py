from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import Session, select

from models import Site, SiteCreate, SiteRead, SiteUpdate, Network, Interface
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])


@router.post("/api/sites", response_model=SiteRead, tags=["sites"])
def create_site(
    site: SiteCreate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    db_site = Site(**site.model_dump(), user_id=user_data["user_id"])
    session.add(db_site)
    session.commit()
    session.refresh(db_site)
    return db_site


@router.put("/api/sites/{site_id}", response_model=SiteRead, tags=["sites"])
def update_site(
    site_id: int,
    site: SiteUpdate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    site_db = session.get(Site, site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if site_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    for key, value in site.model_dump(exclude_unset=True).items():
        setattr(site_db, key, value)

    session.add(site_db)
    session.commit()
    session.refresh(site_db)
    return site_db


@router.get("/api/sites", response_model=list[SiteRead], tags=["sites"])
def read_sites(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    statement = select(Site).where(Site.user_id == user_data["user_id"])
    return session.exec(statement).all()


@router.get("/api/sites/{site_id}", response_model=SiteRead, tags=["sites"])
def read_site(
    site_id: int,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    site_db = session.get(Site, site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if site_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")
    return site_db


@router.delete("/api/sites/{site_id}", tags=["sites"])
def delete_site(
    site_id: int,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    site_db = session.get(Site, site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if site_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    # Cascade: Site -> Network -> Interface
    networks = session.exec(
        select(Network).where(Network.site_id == site_id)
    ).all()
    deleted_networks = 0
    deleted_interfaces = 0
    for network in networks:
        interfaces = session.exec(
            select(Interface).where(Interface.network_id == network.id)
        ).all()
        for iface in interfaces:
            session.delete(iface)
            deleted_interfaces += 1
        session.delete(network)
        deleted_networks += 1

    session.delete(site_db)
    session.commit()
    return {
        "message": "Site deleted",
        "cascade": {
            "networks": deleted_networks,
            "interfaces": deleted_interfaces,
        },
    }
