from datetime import datetime, timedelta, timezone
from sqlmodel import Session, SQLModel, create_engine
from passlib.context import CryptContext
import jwt
from fastapi.security import OAuth2PasswordBearer
from fastapi import Depends, HTTPException
from jwt import exceptions as jwt_exceptions
import os

# SQLite database configuration
sqlite_file_name = "database.db"
sqlite_url = f"sqlite:///{sqlite_file_name}"

# Connection arguments for SQLite
connect_args = {"check_same_thread": False}
engine = create_engine(sqlite_url, connect_args=connect_args)

# Dependency to provide a database session
def get_session():
    with Session(engine) as session:
        yield session 

# Function to create database tables
def create_db_and_tables():
    SQLModel.metadata.create_all(engine)

# Secret key for JWT encoding/decoding (should be kept secure)
# SECRET_KEY = os.urandom(32).hex()  # Uncomment to generate a random key
SECRET_KEY = "b3e7"  # Replace with a secure key in production
ALGORITHM = "HS256"  # Algorithm used for JWT
ACCESS_TOKEN_EXPIRE_SECONDS = 30000  # Token expiration time in seconds

# Password hashing configuration using Argon2
pwd_context = CryptContext(schemes=["argon2"], deprecated="auto")

# Function to hash a password
def get_password_hash(password):
    return pwd_context.hash(password)

# Function to verify a password against its hash
def verify_password(plain_password, hashed_password):
    return pwd_context.verify(plain_password, hashed_password)

# Function to create a JWT access token
def create_access_token(data: dict):
    to_encode = data.copy()
    expire = datetime.now(timezone.utc) + timedelta(seconds=ACCESS_TOKEN_EXPIRE_SECONDS)
    to_encode.update({"exp": expire})  # Add expiration time to the token payload
    encoded_jwt = jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="api/login")

# Function to verify and decode a JWT token
def verify_jwt(token: str = Depends(oauth2_scheme)):
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        user_id: str = payload.get("user_id")
        username: str = payload.get("username")
        if user_id is None:
            raise HTTPException(status_code=401, detail="Invalid token")
        return {"user_id": user_id, "username": username} 
    except jwt_exceptions.PyJWTError:
        raise HTTPException(status_code=401, detail="Invalid token")