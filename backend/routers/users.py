from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session, select
from models import User, RegisterRequest, LoginRequest
from dependencies import get_session, get_password_hash, verify_password, create_access_token, verify_jwt

# Define a router for user-related endpoints, with JWT verification as a dependency
router = APIRouter(dependencies=[Depends(verify_jwt)])

# Endpoint to register a new user
@router.post("/api/register", tags=["users"])
def register(request: RegisterRequest, session: Session = Depends(get_session)) -> dict:
    # Check if the username already exists
    statement = select(User).where(User.username == request.username)
    user = session.exec(statement).first()
    if user:
        raise HTTPException(status_code=400, detail="Username already exists")
    
    # Hash the password and create a new user
    hashed_password = get_password_hash(request.password)
    user = User()
    user.password_hash = hashed_password
    user.username = request.username
    session.add(user)
    session.commit()
    session.refresh(user)
    return {"detail": "User created successfully"}

# Endpoint to log in a user
@router.post("/api/login", tags=["users"])
def login(request: LoginRequest, session: Session = Depends(get_session)) -> dict:
    # Check if the user exists and verify the password
    statement = select(User).where(User.username == request.username)
    user = session.exec(statement).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found or incorrect password")
    if not verify_password(request.password, user.password_hash):
        raise HTTPException(status_code=400, detail="User not found or incorrect password")
    
    # Generate and return an access token
    return {"detail": "Logged in successfully", "access_token": create_access_token({"user_id": user.id, "username": user.username})}

# Endpoint to update user details
@router.put("/api/users/{user_id}", tags=["users"])
def update_user(user_id: int, user: User, session: Session = Depends(get_session), user_data: dict = Depends(verify_jwt)) -> User:
    # Fetch the user from the database
    user_db = session.get(User, user_id)
    if not user_db:
        raise HTTPException(status_code=404, detail="User not found")
    
    # Ensure the user making the request is authorized
    if user_db.id != user_data['user_id']:
        raise HTTPException(status_code=403, detail="Forbidden")
    
    # Update the user's details with the provided data
    user_data = user.dict(exclude_unset=True)
    for key, value in user_data.items():
        setattr(user_db, key, value)

    # Save the updated user to the database
    session.add(user_db)
    session.commit()
    session.refresh(user_db)
    return user_db