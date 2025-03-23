from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import select, Session
from models import Site
from dependencies import get_session, verify_jwt

router = APIRouter(dependencies=[Depends(verify_jwt)])

@router.post("/api/sites", response_model=Site)
def create_site(site: Site, session: Session = Depends(get_session)) -> Site: 
    site.validate_latitude(site.latitude)
    site.validate_longitude(site.longitude)
    session.add(site)
    session.commit()
    session.refresh(site)
    return site

@router.put("/api/sites/{site_id}", response_model=Site)
def update_site(site_id: int, site: Site, session: Session = Depends(get_session)) -> Site:
    site_db = session.get(Site, site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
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

@router.get("/api/sites")
def read_sites(session: Session = Depends(get_session)) -> list[Site]:
    sites = session.exec(select(Site)).all()
    return sites

@router.get("/api/sites/{site_id}")
def read_site(site_id: int, session: Session = Depends(get_session)) -> Site:
    site = session.get(Site, site_id)
    if not site:
        raise HTTPException(status_code=404, detail="Site not found")
    return site

@router.delete("/api/sites/{site_id}")
def delete_site(site_id: int, session: Session = Depends(get_session)) -> Site:
    site = session.get(Site, site_id)
    if not site:
        raise HTTPException(status_code=404, detail="Site not found")
    session.delete(site)
    session.commit()
    return site