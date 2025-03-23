from fastapi import APIRouter, HTTPException, Depends
from typing import Annotated
from sqlmodel import select, Session
from models import User
from dependencies import get_session, oauth2_scheme

router = APIRouter()

fake_users_db = {
    "johndoe": {
        "username": "johndoe",
        "full_name": "John Doe",
        "email": "johndoe@example.com",
        "hashed_password": "fakehashedsecret",
        "disabled": False,
    },
    "alice": {
        "username": "alice",
        "full_name": "Alice Wonderson",
        "email": "alice@example.com",
        "hashed_password": "fakehashedsecret2",
        "disabled": True,
    },
}

@router.get("/api/token")
def token(token: str = Depends(oauth2_scheme)): 
    pass