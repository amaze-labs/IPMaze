from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session, select

from models import User, UserRead, UserUpdate, RegisterRequest, LoginRequest
from dependencies import (
    get_session,
    get_password_hash,
    verify_password,
    create_access_token,
    verify_jwt,
)

# Public endpoints (register/login) must NOT require a JWT.
router = APIRouter()


@router.post("/api/register", tags=["users"])
def register(request: RegisterRequest, session: Session = Depends(get_session)) -> dict:
    statement = select(User).where(User.username == request.username)
    if session.exec(statement).first():
        raise HTTPException(status_code=400, detail="Username already exists")

    user = User(
        username=request.username,
        password_hash=get_password_hash(request.password),
        full_name=request.full_name,
    )
    session.add(user)
    session.commit()
    session.refresh(user)
    return {"detail": "User created successfully"}


@router.post("/api/login", tags=["users"])
def login(request: LoginRequest, session: Session = Depends(get_session)) -> dict:
    statement = select(User).where(User.username == request.username)
    user = session.exec(statement).first()
    if not user or not verify_password(request.password, user.password_hash):
        raise HTTPException(status_code=401, detail="User not found or incorrect password")

    return {
        "detail": "Logged in successfully",
        "access_token": create_access_token(
            {"user_id": user.id, "username": user.username}
        ),
        "token_type": "bearer",
    }


@router.put("/api/users/{user_id}", response_model=UserRead, tags=["users"])
def update_user(
    user_id: int,
    user: UserUpdate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_db = session.get(User, user_id)
    if not user_db:
        raise HTTPException(status_code=404, detail="User not found")
    if user_db.id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    update_data = user.model_dump(exclude_unset=True)
    for key, value in update_data.items():
        setattr(user_db, key, value)

    session.add(user_db)
    session.commit()
    session.refresh(user_db)
    return user_db


@router.get("/api/users/me", response_model=UserRead, tags=["users"])
def read_me(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user = session.get(User, user_data["user_id"])
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    return user
