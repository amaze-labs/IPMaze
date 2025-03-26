from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import select, Session
from models import Site
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])

@router.post("/api/sites", response_model=Site, tags=["sites"])
def create_site(site: Site, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Site: 
    site.user_id = user_data['user_id']
    site.validate_latitude(site.latitude)
    site.validate_longitude(site.longitude)
    session.add(site)
    session.commit()
    session.refresh(site)
    return site

@router.put("/api/sites/{site_id}", response_model=Site, tags=["sites"])
def update_site(site_id: int, site: Site, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Site:
    site_db = session.get(Site, site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if site_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    site_data = site.dict(exclude_unset=True)
    if "id" in site_data:
        site_data.pop("id")
    for key, value in site_data.items():
        setattr(site_db, key, value)
    site.validate_latitude(site.latitude)
    site.validate_longitude(site.longitude)
    session.add(site_db)
    session.commit()
    session.refresh(site_db)
    return site_db

@router.get("/api/sites", tags=["sites"])
def read_sites(session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> list[Site]:
    statement = select(Site).where(Site.user_id == user_data['user_id'])
    sites_db = session.exec(statement).all()
    return sites_db

@router.get("/api/sites/{site_id}", tags=["sites"])
def read_site(site_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Site:
    sites_db = session.get(Site, site_id)
    if not sites_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if sites_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    return sites_db

@router.delete("/api/sites/{site_id}", tags=["sites"])
def delete_site(site_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> dict:
    sites_db = session.get(Site, site_id)
    if not sites_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if sites_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    session.delete(sites_db)
    session.commit()
    return {"message": "Site deleted"}