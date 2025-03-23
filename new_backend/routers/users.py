from fastapi import APIRouter, Depends, HTTPException

from sqlmodel import Session, select
from models import User, RegisterRequest, LoginRequest
from dependencies import get_session, get_password_hash, verify_password, create_access_token, verify_jwt


router = APIRouter()

@router.post("/api/register")
def register(request: RegisterRequest, session: Session = Depends(get_session)):
    statement = select(User).where(User.username == request.username)
    user = session.exec(statement).first()
    if user:
        raise HTTPException(status_code=400, detail="Username already exists")
    hashed_password = get_password_hash(request.password)
    user = User()
    user.password_hash = hashed_password
    user.username = request.username
    user.full_name = request.full_name
    session.add(user)
    session.commit()
    session.refresh(user)
    return {"detail": "User created successfully"}

@router.post("/api/login")
def login(request: LoginRequest, session: Session = Depends(get_session)):
    statement = select(User).where(User.username == request.username)
    user = session.exec(statement).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found or incorrect password.")
    if not verify_password(request.password, user.password_hash):
        raise HTTPException(status_code=400, detail="User not found or incorrect password")
    return {"detail": "Logged in successfully", "access_token": create_access_token({"user_id": user.id, "username": user.username})}


@router.get("/api/protected-route")
def protected_route(user_data: dict = Depends(verify_jwt)):
    user_id = user_data["user_id"]
    username = user_data["username"]
    return {"detail": f"Hello, {username}. You have access to this route. Your user ID is {user_id}"}