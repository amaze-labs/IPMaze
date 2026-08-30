from fastapi import APIRouter, Depends

from dependencies import verify_jwt
from ui_links import nav_links_from_env

router = APIRouter()


@router.get("/api/ui/links", tags=["ui"])
def get_nav_links(user_data: dict = Depends(verify_jwt)) -> dict:
    """Custom sidebar links configured with ``UI_NAV_LINKS``
    (``Label|href[|icon];…``). Authenticated: the operator's internal
    URLs are not for anonymous visitors."""
    return {"links": nav_links_from_env()}
