from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session, select
from models import User, RegisterRequest, LoginRequest
from dependencies import get_session, get_password_hash, verify_password, create_access_token, verify_jwt


router = APIRouter(dependencies=[Depends(verify_jwt)])

@router.post("/api/register", tags=["users"])
def register(request: RegisterRequest, session: Session = Depends(get_session)) -> dict:
    statement = select(User).where(User.username == request.username)
    user = session.exec(statement).first()
    if user:
        raise HTTPException(status_code=400, detail="Username already exists")
    hashed_password = get_password_hash(request.password)
    user = User()
    user.password_hash = hashed_password
    user.username = request.username
    session.add(user)
    session.commit()
    session.refresh(user)
    return {"detail": "User created successfully"}

@router.post("/api/login", tags=["users"])
def login(request: LoginRequest, session: Session = Depends(get_session)) -> dict:
    statement = select(User).where(User.username == request.username)
    user = session.exec(statement).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found or incorrect password")
    if not verify_password(request.password, user.password_hash):
        raise HTTPException(status_code=400, detail="User not found or incorrect password")
    return {"detail": "Logged in successfully", "access_token": create_access_token({"user_id": user.id, "username": user.username})}

@router.put("/api/users/{user_id}", tags=["users"])
def update_user(user_id: int, user: User, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> User:
    user_db = session.get(User, user_id)
    if not user_db:
        raise HTTPException(status_code=404, detail="User not found")
    if user_db.id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    user_data = user.dict(exclude_unset=True)
    for key, value in user_data.items():
        setattr(user_db, key, value)
    session.add(user_db)
    session.commit()
    session.refresh(user_db)
    return user_db