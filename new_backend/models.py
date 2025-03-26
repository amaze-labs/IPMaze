from sqlmodel import Field, SQLModel, JSON
from typing import Optional
from pydantic import BaseModel, field_validator
from ipaddress import ip_network, AddressValueError
import re
from fastapi import HTTPException  # Added import

class User(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    username: str = Field(unique=True)
    password_hash: str
    full_name: str
    avatar_base64: Optional[str] = None

class Site(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    name: str
    description: Optional[str] = None
    latitude: float
    longitude: float
    image_base64: Optional[str] = None
    user_id: int = Field(foreign_key="user.id")

    def validate_latitude(cls, value):
        if not (-90 <= value <= 90):
            raise HTTPException(status_code=400, detail="Latitude must be between -90 and 90")
        return value

    def validate_longitude(cls, value):
        if not (-180 <= value <= 180):
            raise HTTPException(status_code=400, detail="Longitude must be between -180 and 180")
        return value

class Wifi(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    ssid: str
    description: Optional[str] = None
    password: Optional[str] = None
    band: Optional[str] = Field(default=None)
    security: Optional[str] = None
    user_id: int = Field(foreign_key="user.id")

    def validate_ssid(cls, value):
        if len(value.encode('utf-8')) > 32:
            raise HTTPException(status_code=400, detail="SSID must be at most 32 characters in UTF-8")
        return value

    def validate_band(cls, value):
        allowed_bands = ["2.4 Ghz", "5 Ghz", "6 Ghz"]
        if value:
            bands = [b.strip() for b in value.split(",")]
            for band in bands:
                if band not in allowed_bands:
                    raise HTTPException(status_code=400, detail=f"Each band must be one of {allowed_bands}")
        return value

    def validate_security(cls, value):
        allowed_security = ["WEP", "WPA", "WPA2", "WPA3"]
        if value and value not in allowed_security:
            raise HTTPException(status_code=400, detail=f"Security must be one of {allowed_security}")
        return value

class Network(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    subnet: str
    description: Optional[str] = None
    dhcp_range: Optional[str] = None
    dhcp_dns: Optional[str] = None
    vlan: Optional[int] = None
    site_id: int = Field(foreign_key="site.id")
    wifi_id: int = Field(foreign_key="wifi.id")
    user_id: int = Field(foreign_key="user.id")

    def validate_subnet(cls, value):
        try:
            ip_network(value, strict=False)
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid subnet format. Must be in IPv4/CIDR format.")
        return value
    
    def validate_dhcp_range(cls, value):
        if value:
            try:
                start, end = value.split("-")
                ip_network(start, strict=False)
                ip_network(end, strict=False)
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid DHCP range format. Must be in IPv4/32 format.")
        return value    
    
    def validate_dhcp_dns(cls, value):
        if value:
            try:
                ip_network(value, strict=False)
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid DNS format. Must be in IPv4/32 format.")
        return value
    
    def validate_vlan(cls, value):
        if value and not (1 <= value <= 4096):
            raise HTTPException(status_code=400, detail="VLAN must be between 1 and 4096")
        return value
    

class Interface(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    ip: str
    mac: Optional[str] = None
    network_id: int = Field(foreign_key="network.id")
    host_id: int = Field(foreign_key="host.id")
    name: str
    tagged: bool
    user_id: int = Field(foreign_key="user.id")

    def validate_ip(cls, value):
        try:
            ip_network(value, strict=False)
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid IP format. Must be in IPv4/32 format.")
        return value
    
    def validate_mac(cls, value):
        mac_regex = r"^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$"
        if not re.match(mac_regex, value):
            raise HTTPException(status_code=400, detail="Invalid MAC address format.")
        return value

class Host(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    hostname: str
    description: Optional[str] = None
    label_id: Optional[int] = Field(default=None, foreign_key="labels.id")
    user_id: int = Field(foreign_key="user.id")
    virtual: Optional[bool] = False

class Label(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    name: str
    description: Optional[str] = None
    user_id: int = Field(foreign_key="user.id")


# -------------------------

class RegisterRequest(BaseModel):
    username: str
    password: str

class LoginRequest(BaseModel):
    username: str
    password: str