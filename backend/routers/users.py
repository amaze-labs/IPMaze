from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session, select

from models import (
    User,
    UserRead,
    UserUpdate,
    RegisterRequest,
    LoginRequest,
    PasswordChangeRequest,
    Site,
    Wifi,
    Network,
    Interface,
    Host,
    Label,
)
from dependencies import (
    get_session,
    get_password_hash,
    verify_password,
    create_access_token,
    verify_jwt,
)
from logging_config import get_logger

log = get_logger("users")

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
    log.info("User registered: %s (id=%s)", user.username, user.id)
    return {"detail": "User created successfully"}


@router.post("/api/login", tags=["users"])
def login(request: LoginRequest, session: Session = Depends(get_session)) -> dict:
    statement = select(User).where(User.username == request.username)
    user = session.exec(statement).first()
    if not user or not verify_password(request.password, user.password_hash):
        log.warning("Failed login attempt for username=%r", request.username)
        raise HTTPException(status_code=401, detail="User not found or incorrect password")

    log.info("User logged in: %s (id=%s)", user.username, user.id)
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


@router.post("/api/users/me/password", tags=["users"])
def change_my_password(
    request: PasswordChangeRequest,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_db = session.get(User, user_data["user_id"])
    if not user_db:
        raise HTTPException(status_code=404, detail="User not found")

    if not verify_password(request.old_password, user_db.password_hash):
        log.warning(
            "Failed password change (wrong old password) for user_id=%s",
            user_db.id,
        )
        raise HTTPException(status_code=401, detail="Old password is incorrect")

    user_db.password_hash = get_password_hash(request.new_password)
    session.add(user_db)
    session.commit()
    log.info("Password changed for user_id=%s", user_db.id)
    return {"detail": "Password updated"}


@router.delete("/api/users/me", tags=["users"])
def delete_me(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Permanently delete the authenticated user and ALL their owned resources.
    Order is chosen to satisfy foreign keys even when SQLite enforces them."""
    user_id = user_data["user_id"]
    user_db = session.get(User, user_id)
    if not user_db:
        raise HTTPException(status_code=404, detail="User not found")

    counts = {}

    interfaces = session.exec(
        select(Interface).where(Interface.user_id == user_id)
    ).all()
    for x in interfaces:
        session.delete(x)
    counts["interfaces"] = len(interfaces)

    networks = session.exec(select(Network).where(Network.user_id == user_id)).all()
    for x in networks:
        session.delete(x)
    counts["networks"] = len(networks)

    hosts = session.exec(select(Host).where(Host.user_id == user_id)).all()
    for x in hosts:
        session.delete(x)
    counts["hosts"] = len(hosts)

    sites = session.exec(select(Site).where(Site.user_id == user_id)).all()
    for x in sites:
        session.delete(x)
    counts["sites"] = len(sites)

    wifis = session.exec(select(Wifi).where(Wifi.user_id == user_id)).all()
    for x in wifis:
        session.delete(x)
    counts["wifis"] = len(wifis)

    labels = session.exec(select(Label).where(Label.user_id == user_id)).all()
    for x in labels:
        session.delete(x)
    counts["labels"] = len(labels)

    session.delete(user_db)
    session.commit()
    log.info("Account deleted: user_id=%s, cascade=%s", user_id, counts)
    return {"detail": "Account deleted", "cascade": counts}
