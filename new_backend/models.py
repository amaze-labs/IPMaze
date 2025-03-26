from sqlmodel import Field, SQLModel, JSON
from typing import Optional
from pydantic import BaseModel, field_validator
from ipaddress import ip_network, AddressValueError
import re
from fastapi import HTTPException  # Added import

# User model representing application users
class User(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)  # Primary key
    username: str = Field(unique=True)  # Unique username
    password_hash: str  # Hashed password
    full_name: str  # Full name of the user
    avatar_base64: Optional[str] = None  # Optional avatar in base64 format

# Site model representing physical locations
class Site(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)  # Primary key
    name: str  # Name of the site
    description: Optional[str] = None  # Optional description
    latitude: float  # Latitude of the site
    longitude: float  # Longitude of the site
    image_base64: Optional[str] = None  # Optional image in base64 format
    user_id: int = Field(foreign_key="user.id")  # Foreign key to User

    # Validate latitude to ensure it's within valid range
    def validate_latitude(cls, value):
        if not (-90 <= value <= 90):
            raise HTTPException(status_code=400, detail="Latitude must be between -90 and 90")
        return value

    # Validate longitude to ensure it's within valid range
    def validate_longitude(cls, value):
        if not (-180 <= value <= 180):
            raise HTTPException(status_code=400, detail="Longitude must be between -180 and 180")
        return value

# Wifi model representing Wi-Fi networks
class Wifi(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)  # Primary key
    ssid: str  # SSID of the Wi-Fi network
    description: Optional[str] = None  # Optional description
    password: Optional[str] = None  # Optional password
    band: Optional[str] = Field(default=None)  # Wi-Fi band (e.g., 2.4 GHz)
    security: Optional[str] = None  # Security protocol (e.g., WPA2)
    user_id: int = Field(foreign_key="user.id")  # Foreign key to User

    # Validate SSID length
    def validate_ssid(cls, value):
        if len(value.encode('utf-8')) > 32:
            raise HTTPException(status_code=400, detail="SSID must be at most 32 characters in UTF-8")
        return value

    # Validate Wi-Fi band
    def validate_band(cls, value):
        allowed_bands = ["2.4 Ghz", "5 Ghz", "6 Ghz"]
        if value:
            bands = [b.strip() for b in value.split(",")]
            for band in bands:
                if band not in allowed_bands:
                    raise HTTPException(status_code=400, detail=f"Each band must be one of {allowed_bands}")
        return value

    # Validate security protocol
    def validate_security(cls, value):
        allowed_security = ["WEP", "WPA", "WPA2", "WPA3"]
        if value and value not in allowed_security:
            raise HTTPException(status_code=400, detail=f"Security must be one of {allowed_security}")
        return value

# Network model representing network configurations
class Network(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)  # Primary key
    subnet: str  # Subnet in CIDR format
    description: Optional[str] = None  # Optional description
    dhcp_range: Optional[str] = None  # Optional DHCP range
    dhcp_dns: Optional[str] = None  # Optional DNS server
    vlan: Optional[int] = None  # Optional VLAN ID
    site_id: int = Field(foreign_key="site.id")  # Foreign key to Site
    wifi_id: int = Field(foreign_key="wifi.id")  # Foreign key to Wifi
    user_id: int = Field(foreign_key="user.id")  # Foreign key to User

    # Validate subnet format
    def validate_subnet(cls, value):
        try:
            ip_network(value, strict=False)
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid subnet format. Must be in IPv4/CIDR format.")
        return value
    
    # Validate DHCP range format
    def validate_dhcp_range(cls, value):
        if value:
            try:
                start, end = value.split("-")
                ip_network(start, strict=False)
                ip_network(end, strict=False)
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid DHCP range format. Must be in IPv4/32 format.")
        return value    
    
    # Validate DNS server format
    def validate_dhcp_dns(cls, value):
        if value:
            try:
                ip_network(value, strict=False)
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid DNS format. Must be in IPv4/32 format.")
        return value
    
    # Validate VLAN ID range
    def validate_vlan(cls, value):
        if value and not (1 <= value <= 4096):
            raise HTTPException(status_code=400, detail="VLAN must be between 1 and 4096")
        return value

# Interface model representing network interfaces
class Interface(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)  # Primary key
    ip: str  # IP address
    mac: Optional[str] = None  # Optional MAC address
    network_id: int = Field(foreign_key="network.id")  # Foreign key to Network
    host_id: int = Field(foreign_key="host.id")  # Foreign key to Host
    name: str  # Interface name
    tagged: bool  # Whether the interface is tagged
    user_id: int = Field(foreign_key="user.id")  # Foreign key to User

    # Validate IP address format
    def validate_ip(cls, value):
        try:
            ip_network(value, strict=False)
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid IP format. Must be in IPv4/32 format.")
        return value
    
    # Validate MAC address format
    def validate_mac(cls, value):
        mac_regex = r"^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$"
        if not re.match(mac_regex, value):
            raise HTTPException(status_code=400, detail="Invalid MAC address format.")
        return value

# Host model representing devices in the network
class Host(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)  # Primary key
    hostname: str  # Hostname of the device
    description: Optional[str] = None  # Optional description
    label_id: Optional[int] = Field(default=None, foreign_key="labels.id")  # Foreign key to Label
    user_id: int = Field(foreign_key="user.id")  # Foreign key to User
    virtual: Optional[bool] = False  # Whether the host is virtual

# Label model representing labels for categorization
class Label(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)  # Primary key
    name: str  # Label name
    description: Optional[str] = None  # Optional description
    user_id: int = Field(foreign_key="user.id")  # Foreign key to User

# -------------------------

# Request model for user registration
class RegisterRequest(BaseModel):
    username: str  # Username for registration
    password: str  # Password for registration

# Request model for user login
class LoginRequest(BaseModel):
    username: str  # Username for login
    password: str  # Password for login