from sqlmodel import Session, SQLModel, create_engine
from fastapi.security import OAuth2PasswordBearer

sqlite_file_name = "database.db"
sqlite_url = f"sqlite:///{sqlite_file_name}"

connect_args = {"check_same_thread": False}
engine = create_engine(sqlite_url, connect_args=connect_args)

def get_session():
    with Session(engine) as session:
        yield session  # Properly yield session for dependency injection

def create_db_and_tables():
    SQLModel.metadata.create_all(engine)

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="token")