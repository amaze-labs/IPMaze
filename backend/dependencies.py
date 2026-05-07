import os
from datetime import datetime, timedelta, timezone
from uuid import UUID

from sqlalchemy import event
from sqlmodel import Session, SQLModel, create_engine
from passlib.context import CryptContext
import jwt
from jwt import exceptions as jwt_exceptions
from fastapi import Depends, HTTPException
from fastapi.security import OAuth2PasswordBearer
from dotenv import load_dotenv

# Load .env if present (no-op if the file doesn't exist)
load_dotenv()

# ---------------------------------------------------------------------
# Database
# ---------------------------------------------------------------------
sqlite_file_name = os.getenv("DATABASE_FILE", "database.db")
sqlite_url = f"sqlite:///{sqlite_file_name}"

connect_args = {"check_same_thread": False}
engine = create_engine(sqlite_url, connect_args=connect_args)


# Enforce foreign-key constraints on SQLite (off by default).
# This is what makes `ondelete="CASCADE"` and `ondelete="SET NULL"` work.
if engine.dialect.name == "sqlite":

    @event.listens_for(engine, "connect")
    def _enable_sqlite_fk(dbapi_connection, _connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


def get_session():
    with Session(engine) as session:
        yield session


def create_db_and_tables():
    SQLModel.metadata.create_all(engine)


# ---------------------------------------------------------------------
# Auth / JWT
# ---------------------------------------------------------------------
# SECRET_KEY MUST come from the environment.
# Generate a secure value with:
#     python -c "import secrets; print(secrets.token_hex(32))"
SECRET_KEY = os.getenv("SECRET_KEY")
if not SECRET_KEY:
    raise RuntimeError(
        "SECRET_KEY environment variable is not set. "
        "Generate one with: "
        "python -c \"import secrets; print(secrets.token_hex(32))\""
    )

ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_SECONDS = int(os.getenv("ACCESS_TOKEN_EXPIRE_SECONDS", "3600"))

pwd_context = CryptContext(schemes=["argon2"], deprecated="auto")


def get_password_hash(password: str) -> str:
    return pwd_context.hash(password)


def verify_password(plain_password: str, hashed_password: str) -> bool:
    return pwd_context.verify(plain_password, hashed_password)


def create_access_token(data: dict) -> str:
    """Encode a JWT access token. UUID values are serialized as strings."""
    to_encode = {k: (str(v) if isinstance(v, UUID) else v) for k, v in data.items()}
    expire = datetime.now(timezone.utc) + timedelta(seconds=ACCESS_TOKEN_EXPIRE_SECONDS)
    to_encode["exp"] = expire
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


oauth2_scheme = OAuth2PasswordBearer(tokenUrl="api/login")


def verify_jwt(
    token: str = Depends(oauth2_scheme),
    session: Session = Depends(get_session),
) -> dict:
    """Decode the access token and return {'user_id': UUID, 'username': str}.

    Returns 401 for ANY of: malformed token, bad signature, expired token,
    missing user_id claim, or user_id pointing to a non-existent user (e.g.
    after the user was deleted or the DB was dropped)."""
    # Lazy import to keep dependencies importable before models is fully loaded.
    from models import User

    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        user_id_str = payload.get("user_id")
        username = payload.get("username")
        if user_id_str is None:
            raise HTTPException(status_code=401, detail="Invalid token")
        user_id = UUID(user_id_str)
    except (jwt_exceptions.PyJWTError, ValueError):
        raise HTTPException(status_code=401, detail="Invalid token")

    if not session.get(User, user_id):
        raise HTTPException(status_code=401, detail="Invalid token")

    return {"user_id": user_id, "username": username}
