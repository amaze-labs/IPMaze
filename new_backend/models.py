from sqlmodel import Field, SQLModel
from typing import Optional
from pydantic import BaseModel

class User(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    username: str = Field(unique=True)
    password_hash: str
    full_name: str

class Site(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    name: str
    description: Optional[str] = None
    latitude: float
    longitude: float
    image_base64: Optional[str] = None
    user_id: int = Field(foreign_key="user.id")

class Wifi(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    ssid: str
    description: str
    password: str
    band: str
    security: str
    user_id: int = Field(foreign_key="user.id")

class Network(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    subnet: str
    description: str
    dhcp_range: str
    dhcp_dns: str
    vlan: int
    site_id: int = Field(foreign_key="site.id")
    wifi_id: int = Field(foreign_key="wifi.id")
    user_id: int = Field(foreign_key="user.id")

class Interface(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    ip: str
    mac: str
    network_id: int = Field(foreign_key="network.id")
    host_id: int = Field(foreign_key="host.id")
    name: str
    tagged: bool
    user_id: int = Field(foreign_key="user.id")

class Host(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    hostname: str
    description: str
    label_id: int = Field(foreign_key="labels.id")
    user_id: int = Field(foreign_key="user.id")

class Labels(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    name: str
    description: str
    user_id: int = Field(foreign_key="user.id")


# -------------------------

class RegisterRequest(BaseModel):
    username: str
    password: str
    full_name: Optional[str] = None

class LoginRequest(BaseModel):
    username: str
    password: str

class Token(BaseModel):
    access_token: str
    token_type: str


class TokenData(BaseModel):
    username: str | None = None