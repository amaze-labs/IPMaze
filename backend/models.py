from typing import Optional
from ipaddress import ip_address, ip_network
import re

from sqlmodel import Field, SQLModel
from pydantic import BaseModel, field_validator, model_validator

# =====================================================================
# Constants used by validators
# =====================================================================

ALLOWED_BANDS = {"2.4 Ghz", "5 Ghz", "6 Ghz"}
ALLOWED_SECURITY = {"WEP", "WPA", "WPA2", "WPA3"}
MAC_REGEX = re.compile(r"^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$")


# =====================================================================
# USER
# =====================================================================

class UserBase(SQLModel):
    username: str = Field(unique=True)
    full_name: Optional[str] = None
    avatar_base64: Optional[str] = None


class User(UserBase, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    password_hash: str


class UserRead(UserBase):
    id: int


class UserUpdate(SQLModel):
    full_name: Optional[str] = None
    avatar_base64: Optional[str] = None


# =====================================================================
# SITE
# =====================================================================

class SiteBase(SQLModel):
    name: str
    description: Optional[str] = None
    latitude: float
    longitude: float
    image_base64: Optional[str] = None

    @field_validator("latitude")
    @classmethod
    def _validate_latitude(cls, v: float) -> float:
        if not -90 <= v <= 90:
            raise ValueError("Latitude must be between -90 and 90")
        return v

    @field_validator("longitude")
    @classmethod
    def _validate_longitude(cls, v: float) -> float:
        if not -180 <= v <= 180:
            raise ValueError("Longitude must be between -180 and 180")
        return v


class Site(SiteBase, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    user_id: int = Field(foreign_key="user.id")


class SiteCreate(SiteBase):
    pass


class SiteRead(SiteBase):
    id: int
    user_id: int


class SiteUpdate(SQLModel):
    name: Optional[str] = None
    description: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    image_base64: Optional[str] = None

    @field_validator("latitude")
    @classmethod
    def _validate_latitude(cls, v):
        if v is not None and not -90 <= v <= 90:
            raise ValueError("Latitude must be between -90 and 90")
        return v

    @field_validator("longitude")
    @classmethod
    def _validate_longitude(cls, v):
        if v is not None and not -180 <= v <= 180:
            raise ValueError("Longitude must be between -180 and 180")
        return v


# =====================================================================
# WIFI
# =====================================================================

class WifiBase(SQLModel):
    ssid: str
    description: Optional[str] = None
    password: Optional[str] = None
    band: Optional[str] = None
    security: Optional[str] = None

    @field_validator("ssid")
    @classmethod
    def _validate_ssid(cls, v: str) -> str:
        if len(v.encode("utf-8")) > 32:
            raise ValueError("SSID must be at most 32 bytes in UTF-8")
        return v

    @field_validator("band")
    @classmethod
    def _validate_band(cls, v):
        if v is None:
            return v
        bands = [b.strip() for b in v.split(",")]
        for band in bands:
            if band not in ALLOWED_BANDS:
                raise ValueError(f"Each band must be one of {sorted(ALLOWED_BANDS)}")
        return v

    @field_validator("security")
    @classmethod
    def _validate_security(cls, v):
        if v is None:
            return v
        if v not in ALLOWED_SECURITY:
            raise ValueError(f"Security must be one of {sorted(ALLOWED_SECURITY)}")
        return v


class Wifi(WifiBase, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    user_id: int = Field(foreign_key="user.id")


class WifiCreate(WifiBase):
    pass


class WifiRead(WifiBase):
    id: int
    user_id: int


class WifiUpdate(SQLModel):
    ssid: Optional[str] = None
    description: Optional[str] = None
    password: Optional[str] = None
    band: Optional[str] = None
    security: Optional[str] = None

    @field_validator("ssid")
    @classmethod
    def _validate_ssid(cls, v):
        if v is not None and len(v.encode("utf-8")) > 32:
            raise ValueError("SSID must be at most 32 bytes in UTF-8")
        return v

    @field_validator("band")
    @classmethod
    def _validate_band(cls, v):
        if v is None:
            return v
        bands = [b.strip() for b in v.split(",")]
        for band in bands:
            if band not in ALLOWED_BANDS:
                raise ValueError(f"Each band must be one of {sorted(ALLOWED_BANDS)}")
        return v

    @field_validator("security")
    @classmethod
    def _validate_security(cls, v):
        if v is not None and v not in ALLOWED_SECURITY:
            raise ValueError(f"Security must be one of {sorted(ALLOWED_SECURITY)}")
        return v


# =====================================================================
# NETWORK
# =====================================================================

class NetworkBase(SQLModel):
    subnet: str
    description: Optional[str] = None
    dhcp_range: Optional[str] = None
    dhcp_dns: Optional[str] = None
    vlan: Optional[int] = None

    @field_validator("subnet")
    @classmethod
    def _validate_subnet(cls, v: str) -> str:
        try:
            ip_network(v, strict=False)
        except ValueError:
            raise ValueError("Invalid subnet format. Must be in IPv4/CIDR format.")
        return v

    @field_validator("dhcp_range")
    @classmethod
    def _validate_dhcp_range(cls, v):
        if v is None:
            return v
        try:
            start, end = v.split("-")
            ip_address(start.strip())
            ip_address(end.strip())
        except ValueError:
            raise ValueError("Invalid DHCP range format. Must be 'start_ip-end_ip'.")
        return v

    @field_validator("dhcp_dns")
    @classmethod
    def _validate_dhcp_dns(cls, v):
        if v is None:
            return v
        try:
            ip_address(v)
        except ValueError:
            raise ValueError("Invalid DNS format. Must be a valid IPv4 address.")
        return v

    @field_validator("vlan")
    @classmethod
    def _validate_vlan(cls, v):
        if v is None:
            return v
        if not 1 <= v <= 4096:
            raise ValueError("VLAN must be between 1 and 4096")
        return v

    @model_validator(mode="after")
    def _validate_dhcp_range_in_subnet(self):
        # Both fields validated individually above; here we check coherence.
        if self.dhcp_range:
            net = ip_network(self.subnet, strict=False)
            start_str, end_str = [s.strip() for s in self.dhcp_range.split("-")]
            start_ip = ip_address(start_str)
            end_ip = ip_address(end_str)
            if start_ip > end_ip:
                raise ValueError("DHCP range start IP must be <= end IP")
            if start_ip not in net or end_ip not in net:
                raise ValueError("DHCP range must be within the subnet")
        return self


class Network(NetworkBase, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    site_id: int = Field(foreign_key="site.id")
    wifi_id: int = Field(foreign_key="wifi.id")
    user_id: int = Field(foreign_key="user.id")


class NetworkCreate(NetworkBase):
    site_id: int
    wifi_id: int


class NetworkRead(NetworkBase):
    id: int
    site_id: int
    wifi_id: int
    user_id: int


class NetworkUpdate(SQLModel):
    subnet: Optional[str] = None
    description: Optional[str] = None
    dhcp_range: Optional[str] = None
    dhcp_dns: Optional[str] = None
    vlan: Optional[int] = None
    site_id: Optional[int] = None
    wifi_id: Optional[int] = None

    @field_validator("subnet")
    @classmethod
    def _validate_subnet(cls, v):
        if v is None:
            return v
        try:
            ip_network(v, strict=False)
        except ValueError:
            raise ValueError("Invalid subnet format. Must be in IPv4/CIDR format.")
        return v

    @field_validator("dhcp_range")
    @classmethod
    def _validate_dhcp_range(cls, v):
        if v is None:
            return v
        try:
            start, end = v.split("-")
            ip_address(start.strip())
            ip_address(end.strip())
        except ValueError:
            raise ValueError("Invalid DHCP range format. Must be 'start_ip-end_ip'.")
        return v

    @field_validator("dhcp_dns")
    @classmethod
    def _validate_dhcp_dns(cls, v):
        if v is None:
            return v
        try:
            ip_address(v)
        except ValueError:
            raise ValueError("Invalid DNS format. Must be a valid IPv4 address.")
        return v

    @field_validator("vlan")
    @classmethod
    def _validate_vlan(cls, v):
        if v is not None and not 1 <= v <= 4096:
            raise ValueError("VLAN must be between 1 and 4096")
        return v


# =====================================================================
# INTERFACE
# =====================================================================

class InterfaceBase(SQLModel):
    ip: str
    mac: Optional[str] = None
    name: str
    tagged: bool = False

    @field_validator("ip")
    @classmethod
    def _validate_ip(cls, v: str) -> str:
        try:
            ip_address(v)
        except ValueError:
            raise ValueError("Invalid IP format. Must be a valid IPv4 address.")
        return v

    @field_validator("mac")
    @classmethod
    def _validate_mac(cls, v):
        if v is None:
            return v
        if not MAC_REGEX.match(v):
            raise ValueError("Invalid MAC address format.")
        return v


class Interface(InterfaceBase, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    network_id: int = Field(foreign_key="network.id")
    host_id: int = Field(foreign_key="host.id")
    user_id: int = Field(foreign_key="user.id")


class InterfaceCreate(InterfaceBase):
    network_id: int
    host_id: int


class InterfaceRead(InterfaceBase):
    id: int
    network_id: int
    host_id: int
    user_id: int


class InterfaceUpdate(SQLModel):
    ip: Optional[str] = None
    mac: Optional[str] = None
    name: Optional[str] = None
    tagged: Optional[bool] = None
    network_id: Optional[int] = None
    host_id: Optional[int] = None

    @field_validator("ip")
    @classmethod
    def _validate_ip(cls, v):
        if v is None:
            return v
        try:
            ip_address(v)
        except ValueError:
            raise ValueError("Invalid IP format. Must be a valid IPv4 address.")
        return v

    @field_validator("mac")
    @classmethod
    def _validate_mac(cls, v):
        if v is None:
            return v
        if not MAC_REGEX.match(v):
            raise ValueError("Invalid MAC address format.")
        return v


# =====================================================================
# HOST
# =====================================================================

class HostBase(SQLModel):
    hostname: str
    description: Optional[str] = None
    label_id: Optional[int] = Field(default=None, foreign_key="label.id")
    virtual: Optional[bool] = False


class Host(HostBase, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    user_id: int = Field(foreign_key="user.id")


class HostCreate(HostBase):
    pass


class HostRead(HostBase):
    id: int
    user_id: int


class HostUpdate(SQLModel):
    hostname: Optional[str] = None
    description: Optional[str] = None
    label_id: Optional[int] = None
    virtual: Optional[bool] = None


# =====================================================================
# LABEL
# =====================================================================

class LabelBase(SQLModel):
    name: str
    description: Optional[str] = None


class Label(LabelBase, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    user_id: int = Field(foreign_key="user.id")


class LabelCreate(LabelBase):
    pass


class LabelRead(LabelBase):
    id: int
    user_id: int


class LabelUpdate(SQLModel):
    name: Optional[str] = None
    description: Optional[str] = None


# =====================================================================
# Cross-resource validation helpers
# (used by routers when validators on a single schema aren't enough)
# =====================================================================

def assert_ip_in_subnet(ip: str, subnet: str) -> None:
    """Raise ValueError if `ip` is not contained in `subnet`."""
    net = ip_network(subnet, strict=False)
    if ip_address(ip) not in net:
        raise ValueError(f"IP {ip} is not within subnet {subnet}")


def assert_network_coherent(
    subnet: str,
    dhcp_range: Optional[str],
) -> None:
    """Re-run the cross-field check used in NetworkBase, on arbitrary values.
    Useful in routers after merging an update into the existing record."""
    if not dhcp_range:
        return
    net = ip_network(subnet, strict=False)
    start_str, end_str = [s.strip() for s in dhcp_range.split("-")]
    start_ip = ip_address(start_str)
    end_ip = ip_address(end_str)
    if start_ip > end_ip:
        raise ValueError("DHCP range start IP must be <= end IP")
    if start_ip not in net or end_ip not in net:
        raise ValueError("DHCP range must be within the subnet")


# =====================================================================
# AUTH
# =====================================================================

class RegisterRequest(BaseModel):
    username: str
    password: str
    full_name: Optional[str] = None


class LoginRequest(BaseModel):
    username: str
    password: str


class TokenResponse(BaseModel):
    detail: str
    access_token: str
    token_type: str = "bearer"


class PasswordChangeRequest(BaseModel):
    old_password: str
    new_password: str
