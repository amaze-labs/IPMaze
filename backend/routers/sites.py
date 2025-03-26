from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import select, Session
from models import Site
from dependencies import get_session, verify_jwt

# Define a router for site-related endpoints, with JWT verification as a dependency
router = APIRouter(dependencies=[Depends(verify_jwt)])

# Endpoint to create a new site
@router.post("/api/sites", response_model=Site, tags=["sites"])
def create_site(site: Site, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Site: 
    # Assign the user ID from the JWT to the site
    site.user_id = user_data['user_id']
    
    # Validate latitude and longitude
    site.validate_latitude(site.latitude)
    site.validate_longitude(site.longitude)
    
    # Add the site to the database
    session.add(site)
    session.commit()
    session.refresh(site)
    return site

# Endpoint to update an existing site
@router.put("/api/sites/{site_id}", response_model=Site, tags=["sites"])
def update_site(site_id: int, site: Site, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Site:
    # Fetch the site from the database
    site_db = session.get(Site, site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    
    # Ensure the user owns the site
    if site_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Update the site with new data
    site_data = site.dict(exclude_unset=True)
    if "id" in site_data:
        site_data.pop("id")
    for key, value in site_data.items():
        setattr(site_db, key, value)
    
    # Validate updated latitude and longitude
    site.validate_latitude(site.latitude)
    site.validate_longitude(site.longitude)
    
    # Save changes to the database
    session.add(site_db)
    session.commit()
    session.refresh(site_db)
    return site_db

# Endpoint to retrieve all sites for the authenticated user
@router.get("/api/sites", tags=["sites"])
def read_sites(session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> list[Site]:
    # Query sites belonging to the user
    statement = select(Site).where(Site.user_id == user_data['user_id'])
    sites_db = session.exec(statement).all()
    return sites_db

# Endpoint to retrieve a specific site by ID
@router.get("/api/sites/{site_id}", tags=["sites"])
def read_site(site_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> Site:
    # Fetch the site from the database
    sites_db = session.get(Site, site_id)
    if not sites_db:
        raise HTTPException(status_code=404, detail="Site not found")
    
    # Ensure the user owns the site
    if sites_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    return sites_db

# Endpoint to delete a specific site by ID
@router.delete("/api/sites/{site_id}", tags=["sites"])
def delete_site(site_id: int, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> dict:
    # Fetch the site from the database
    sites_db = session.get(Site, site_id)
    if not sites_db:
        raise HTTPException(status_code=404, detail="Site not found")
    
    # Ensure the user owns the site
    if sites_db.user_id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Delete the site from the database
    session.delete(sites_db)
    session.commit()
    return {"message": "Site deleted"}