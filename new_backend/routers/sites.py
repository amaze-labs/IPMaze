from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import select, Session
from models import Site
from dependencies import get_session, verify_jwt

router = APIRouter()

@router.post("/api/sites", response_model=Site)
def create_site(site: Site, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Site: 
    site.user_id = user_data['user_id']
    session.add(site)
    session.commit()
    session.refresh(site)
    return site

@router.put("/api/sites/{site_id}", response_model=Site)
def update_site(site_id: int, site: Site, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Site:
    site_db = session.get(Site, site_id)
    if site_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    site_data = site.dict(exclude_unset=True)
    if "id" in site_data:
        site_data.pop("id")
    for key, value in site_data.items():
        setattr(site_db, key, value)
    session.add(site_db)
    session.commit()
    session.refresh(site_db)
    return site_db

@router.get("/api/sites")
def read_sites(session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> list[Site]:
    statement = select(Site).where(Site.user_id == user_data['user_id'])
    sites = session.exec(statement).all()
    return sites

@router.get("/api/sites/{site_id}")
def read_site(site_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Site:
    site_db = session.get(Site, site_id)
    if site_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    return site_db

@router.delete("/api/sites/{site_id}")
def delete_site(site_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> dict:
    site_db = session.get(Site, site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if site_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    session.delete(site_db)
    session.commit()
    return {"detail": "Site deleted successfully."}