"""
Bulk export / import of all the authenticated user's data, as JSON.

Design constraints (explicit security goals):

1. NO real UUIDs leak between users. The exported document contains only
   *local* references ("_ref") prefixed by entity type (s_, w_, n_, l_, h_).
   On import those refs are mapped to freshly generated UUIDs owned by the
   importing user — so a JSON exported by user A and imported by user B
   cannot inject anything into A's records, even by tampering.
2. ANY `id` / `user_id` / `created_at` / `updated_at` field present in the
   payload is silently ignored (Pydantic `extra="ignore"`). The user
   identity always comes from the JWT, never from the document.
3. Replace mode (default): the user's existing data is wiped *before*
   importing. Everything runs inside one transaction, so a failure leaves
   the DB exactly as it was.
"""

from __future__ import annotations

import os
from collections import Counter, defaultdict
from ipaddress import ip_address, ip_network
from datetime import datetime, timezone
from typing import Annotated, List, Optional
from uuid import UUID, uuid4

from annotated_types import MaxLen
from fastapi import APIRouter, Depends, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import (
    BaseModel,
    ConfigDict,
    FailFast,
    Field,
    ValidationError,
    field_validator,
    model_validator,
)
from sqlalchemy import delete, update
from sqlmodel import Session, select
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException

from account_schedule import closing_workspaces
from api_errors import ApiError, api_error, cut, invalid
from db_lock import read_snapshot
from db_types import ids_in
from dependencies import (
    RequestContext,
    get_context,
    get_session,
    is_token_call,
    require_browser_session,
    require_write,
)
from audit import record_audit, actor_from_ctx, request_fields
from logging_config import get_logger
import models as _m
import schema_doc
from schema_doc import enum_of
from models import (
    ALLOWED_BOND_MODES,
    ALLOWED_PORT_ROLES,
    DESCRIPTION_MAX,
    NAME_MAX,
    NETWORK_KIND_MESH,
    NETWORK_KIND_SITE,
    NOT_BOOL,
    OWNED_MODELS,
    PAGES_TOTAL_MAX,
    ROLE_ADMIN,
    SITE_IMAGE_MAX_BASE64_CHARS,
    SUBNET_MAX,
    normalize_base64_image,
    normalize_site_emoji,
    ApplianceLink,
    ApplianceAddress,
    ApplianceParent,
    AppliancePortBridge,
    broadcasts,
    refuse_empty_panel,
    validate_integrated_ap,
    validate_virtual,
    AppliancePort,
    AppliancePortBase,
    ApplianceWifi,
    Bond,
    Cluster,
    ClusterBase,
    Float,
    Host,
    HostBase,
    HostLabel,
    HostLink,
    HostParent,
    InLineDevice,
    InLineStep,
    Int,
    Interface,
    InterfaceBase,
    InterfaceBridge,
    InterfaceWifiAp,
    UPLINK_ROLE_DEFAULT,
    Uplink,
    UplinkWrite,
    IpReservation,
    IpReservationBase,
    Label,
    LabelBase,
    Network,
    NetworkAppliance,
    NetworkScanIgnore,
    NetworkWifi,
    NetworkApplianceBase,
    PanelLayout,
    PortNumber,
    PortPrefix,
    PublicAddress,
    NetworkBase,
    Overlay,
    OverlayBase,
    OverlayMember,
    OverlayMemberBase,
    OverlayRoute,
    OverlayRouteBase,
    Page,
    PageBase,
    ScanIgnoreCreate,
    Site,
    SiteCreate,
    SiteVpn,
    SiteVpnBase,
    Vip,
    VipAppliance,
    VipBase,
    Wifi,
    WifiVaultParams,
    is_wifi_secret,
    WifiBase,
    assert_network_coherent,
    find_ip_collision_in_network,
    is_cloud_kind,
    next_site_color,
    normalize_public_address,
    split_public_address,
    validate_appliance_fields,
    validate_public_address_links,
    validate_way_out,
)
from page_links import to_ids, to_refs
from appliance_maintenance import intrinsic_uplink_values
from models import AP_UPLINK_PORT_NUMBER
from routers._in_line import check_kind, check_position, load_paths
from routers._import_document import IMPORT_TURN, DocumentReader
from routers._wifi_vault import get_vault, set_vault
from routers._appliance_addresses import load_appliance_addresses
from routers._appliance_placement import load_parent_ids, load_port_bridges
from routers._cloud import Component, Subnet, check_site
from routers._iface_wifi import hold_wifi_links, interface_ap_ids, network_wifi_links
from routers._port_name import port_name, printed_name
from routers._public_addresses import load_lines, place_of_old_value
from routers._router_pair import record_deduced_routers, vip_router_ids
from routers._scope import owner_fields, scope_list

router = APIRouter(dependencies=[Depends(get_context)], tags=["transfer"])
log = get_logger("transfer")

SCHEMA_ID = "ipmaze-export-v1"


# =====================================================================
#  Pydantic schemas for the IMPORT payload
#  (Export uses plain dict serialization — see export_all below.)
# =====================================================================

# extra="ignore" is the most important line in this file: it makes Pydantic
# silently drop any unexpected key (e.g. an `id`, `user_id`, `created_at`
# left over from another system). populate_by_name lets us name the Python
# field `ref` while accepting `_ref` in the JSON.
_COMMON_CFG = ConfigDict(populate_by_name=True, extra="ignore")

# Hard ceiling per resource list in an import document, and per list of refs
# inside a row (#445: a ref list can't name more rows than the document can
# hold). No export that fits `MAX_IMPORT_BYTES` reaches it: at 10,000 a large
# workspace could not restore its own backup (#563). What bounds a document in
# practice is `MAX_IMPORT_ROWS`; this stays the ceiling when that is raised.
_IMPORT_LIST_MAX = 250_000

# Rows one document may hold, every list added up, the lists inside a row
# included (refs, each a link to write; DNS servers; a front panel's blocks). It is about what one import costs the process in
# time and memory, so unlike the list ceiling it CAN refuse a workspace's own
# export: the operator raises it. A few rows aren't counted because nothing
# in the document lists them (an access point's uplink, the device interface
# an older document's bond lacks): at most one per appliance or bond.
MAX_IMPORT_ROWS = int(os.getenv("MAX_IMPORT_ROWS", "50000"))


# The document's fields are documented as the CRUD models document them
# (#421) — schema only, never a check here: each row goes through those
# models below (`_crud_validate`), and a refusal is the import's own error.
_Ipv4 = Annotated[str, schema_doc.IPV4]
_Ipv4OrBlank = Annotated[Optional[str], schema_doc.IPV4.but(blank_ok=True)]
_Ipv4Cidr = Annotated[str, schema_doc.IPV4_CIDR]
_IpAny = Annotated[str, schema_doc.IP_ANY]
_Mac = Annotated[str, schema_doc.MAC]
# A site's or a line's one address before #610, read by the rules of that
# upgrade (`_insert_public_addresses`). No validator on purpose: what isn't an
# address is kept with a warning.
_OldAddress = Annotated[Optional[str], schema_doc.PUBLIC_ADDRESS_IMPORTED]


# A reference is a name inside the document: `_ref`, whatever points at one,
# and `$schema`. The export's are a few characters (`if_1234`). An error
# repeats them, so they are bounded here; every other text is by the CRUD
# models, whose error names the row (`_row` cuts the name).
_REF_MAX = 200
_Ref = Annotated[str, Field(max_length=_REF_MAX)]


class SiteIn(BaseModel):
    model_config = _COMMON_CFG
    ref: _Ref = Field(alias="_ref")
    name: str
    description: Optional[str] = None
    # Missing or null = no position (#572); one alone is refused.
    latitude: Optional[Float] = None
    longitude: Optional[Float] = None
    image_base64: Optional[str] = None
    icon_emoji: Optional[str] = None
    download_mbps: Optional[Float] = None
    upload_mbps: Optional[Float] = None
    # Before #610, no longer exported: `public_addresses` has them.
    public_subnet: _OldAddress = Field(default=None, max_length=SUBNET_MAX)
    # Missing in an older backup: assigned on import like a new site (#247).
    color: Optional[Annotated[str, enum_of(_m.SITE_COLORS)]] = None
    # Missing (or null) in an older backup = false: the alert is opt-in
    # (#190), the same default a new site gets.
    speedtest_expected: bool = False
    # Missing (or null) in a document before #528 = not a cloud site.
    cloud: bool = False
    region: Optional[str] = None
    zone: Optional[str] = None

    @field_validator("speedtest_expected", "cloud", mode="before")
    @classmethod
    def _expected_defaults_false(cls, v):
        return False if v is None else v

    @field_validator("image_base64")
    @classmethod
    def _validate_image(cls, v):
        # Same normalizer + cap as the CRUD path (SiteBase/SiteUpdate) —
        # an import must not smuggle in a payload PUT would reject.
        return normalize_base64_image(
            v, SITE_IMAGE_MAX_BASE64_CHARS, "Site image"
        )

    @field_validator("icon_emoji", mode="before")
    @classmethod
    def _validate_emoji(cls, v):
        # Lenient on import, unlike the image: an emoji is decoration, and
        # a backup must restore — a value PUT would reject is dropped.
        try:
            return normalize_site_emoji(v)
        except ValueError:
            log.warning("Import: dropped an invalid site emoji")
            return None

    @model_validator(mode="after")
    def _photo_wins_over_emoji(self):
        # The CRUD path answers 422 when both are sent; a backup must
        # restore instead, so the photo is kept and the emoji dropped.
        if self.image_base64 is not None and self.icon_emoji is not None:
            self.icon_emoji = None
        return self


class WifiIn(BaseModel):
    model_config = _COMMON_CFG
    ref: _Ref = Field(alias="_ref")
    ssid: str
    description: Optional[str] = None
    password: Optional[str] = None
    band: Optional[Annotated[str, schema_doc.SchemaDoc(pattern=_m.WIFI_BAND_PATTERN)]] = None
    security: Optional[Annotated[str, enum_of(_m.ALLOWED_SECURITY)]] = None


class LabelIn(BaseModel):
    model_config = _COMMON_CFG
    ref: _Ref = Field(alias="_ref")
    name: str
    description: Optional[str] = None


class ClusterIn(BaseModel):
    model_config = _COMMON_CFG
    ref: _Ref = Field(alias="_ref")
    name: str
    description: Optional[str] = None


class ScanIgnoreIn(BaseModel):
    """A device left out of what a scan of its network finds (#595)."""
    model_config = _COMMON_CFG
    mac: Optional[_Mac] = None
    ip: Optional[_Ipv4] = None
    note: Optional[str] = None


class NetworkIn(BaseModel):
    model_config = _COMMON_CFG
    ref: _Ref = Field(alias="_ref")
    subnet: _Ipv4Cidr
    description: Optional[str] = None
    gateway: Optional[_IpAny] = None
    dhcp_start: Optional[_IpAny] = None
    dhcp_end: Optional[_IpAny] = None
    dhcp_dns: Optional[Annotated[List[_IpAny], MaxLen(_IMPORT_LIST_MAX), FailFast()]] = None
    vlan: Optional[Int] = None
    # `site` or `mesh` (#343). Absent in a document written before mesh
    # networks: resolved on import by `_resolve_network_kinds`, the
    # migration's rule. A mesh network has no site, so `site_ref` is
    # optional here and required of a site network by the M1 check.
    kind: Optional[Annotated[str, enum_of(_m.NETWORK_KINDS)]] = None
    site_ref: Optional[_Ref] = None
    wifi_refs: List[_Ref] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    # Documents before #576: the one Wi-Fi a network had.
    wifi_ref: Optional[_Ref] = None
    # At a cloud site (#717): the appliance it goes out through, or none at
    # all. Absent in older documents.
    cloud_network_ref: Optional[_Ref] = None
    way_out_ref: Optional[_Ref] = None
    no_way_out: bool = False
    # What a scan's finds leave out (#595), never what it saw. Absent in older
    # documents.
    scan_ignores_pool: bool = False
    scan_ignores: List[ScanIgnoreIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)

    @field_validator("no_way_out", "scan_ignores_pool", mode="before")
    @classmethod
    def _defaults_false(cls, v):
        return False if v is None else v

    # Generic external-ownership tag (round-tripped verbatim so a mirrored
    # backup re-imports as still-owned by its integration).
    external_source: Optional[str] = None
    external_id: Optional[str] = None

    @model_validator(mode="after")
    def _legacy_wifi_ref(self):
        if self.wifi_ref is not None and not self.wifi_refs:
            self.wifi_refs = [self.wifi_ref]
        self.wifi_ref = None
        return self


class HostIn(BaseModel):
    model_config = _COMMON_CFG
    ref: _Ref = Field(alias="_ref")
    hostname: str
    description: Optional[str] = None
    # "physical" | "virtual" — defaults to "physical" if omitted so
    # documents produced before the field existed still import cleanly.
    kind: Annotated[str, enum_of(_m.ALLOWED_HOST_KINDS)] = "physical"
    # Optional (#211); a document from before the field imports with none.
    role: Optional[Annotated[str, enum_of(_m.HOST_ROLES)]] = None
    ssh_options: Optional[_m.SshOptions] = None
    label_refs: List[_Ref] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    cluster_ref: Optional[_Ref] = None
    # Optional pointer at another host in the SAME document (the PRIMARY/current
    # hypervisor). Only valid when kind == "virtual"; the referenced host must
    # have kind == "physical". Validated cross-doc in the import pass below.
    parent_host_ref: Optional[_Ref] = None
    # The full eligible HA placement set (#69), refs of every parent host. The
    # primary (`parent_host_ref`) is one of these. A legacy doc with only
    # `parent_host_ref` → set = [parent_host_ref].
    parent_host_refs: List[_Ref] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    # Generic external-ownership tag (round-tripped verbatim).
    external_source: Optional[str] = None
    external_id: Optional[str] = None


class InterfaceIn(BaseModel):
    model_config = _COMMON_CFG
    # Optional `_ref` so an interface can be the target of an appliance link.
    # Older documents have none; such interfaces simply aren't link-able.
    ref: Optional[_Ref] = Field(default=None, alias="_ref")
    # Optional since #201: many devices expose no interface name.
    name: Optional[str] = None
    ip: _Ipv4OrBlank = None
    mac: Optional[_Mac] = None
    tagged: bool = False
    # How the address is assigned. Absent in every document written before the
    # field existed, so it is inferred from the IP there — an address means
    # `static`, none means `none` — which is exactly what those rows meant.
    addressing: Optional[Annotated[str, enum_of(_m.ALLOWED_INTERFACE_ADDRESSING)]] = None
    # The PoE it needs (#583); absent in older documents.
    poe_needed: Optional[Annotated[str, enum_of(_m.ALLOWED_POE_NEEDS)]] = None
    # Its port's type and speed (#726); absent in older documents.
    media: Optional[Annotated[str, enum_of(_m.ALLOWED_INTERFACE_MEDIA)]] = None
    speed: Optional[Annotated[str, enum_of(_m.ALLOWED_PORT_SPEEDS)]] = None
    host_ref: _Ref
    # Optional — an interface need not be on a network (and with no network
    # there is no IP; both validated below, mirroring InterfaceCreate).
    network_ref: Optional[_Ref] = None
    # Intra-host virtual stacking: the SAME-HOST interface this one is bridged
    # to (vmbr0 → vlan69). Optional; validated below.
    bridged_to_ref: Optional[_Ref] = None
    # Place among the host's interfaces (#199); absent in older documents.
    position: Optional[Annotated[int, Field(ge=0, le=1023), NOT_BOOL]] = None
    # Wireless connection (#204): the Wi-Fi, and the APs it joins (#363;
    # empty = any AP broadcasting it). Same rules as the API, below.
    wifi_ref: Optional[_Ref] = None
    wifi_ap_refs: List[_Ref] = Field(default_factory=list, max_length=64, fail_fast=True)
    # Documents before #363: the one AP it was pinned to.
    wifi_ap_ref: Optional[_Ref] = None

    @model_validator(mode="after")
    def _legacy_ap_ref(self):
        if self.wifi_ap_ref is not None and not self.wifi_ap_refs:
            self.wifi_ap_refs = [self.wifi_ap_ref]
        self.wifi_ap_ref = None
        return self

    @field_validator("ip")
    @classmethod
    def _empty_ip_to_none(cls, v):
        # Mirror the model validator: a hand-edited document with ip:"" (or
        # whitespace) must collapse to None so it doesn't collide on the
        # network_id/ip unique constraint ("" is not NULL-distinct in SQLite).
        if v is None or (isinstance(v, str) and not v.strip()):
            return None
        return v


class VipIn(BaseModel):
    model_config = _COMMON_CFG
    # Named by the public addresses it has (#610); missing in an older document.
    ref: Optional[_Ref] = Field(default=None, alias="_ref")
    hostname: str
    description: Optional[str] = None
    ip: _Ipv4
    mac: Optional[_Mac] = None
    network_ref: _Ref
    cluster_ref: Optional[_Ref] = None
    # The routers that hold it (#664). Missing = a document from before, where
    # they were deduced.
    appliance_refs: Optional[List[_Ref]] = Field(default=None, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    # Generic external-ownership tag (round-tripped verbatim).
    external_source: Optional[str] = None
    external_id: Optional[str] = None


class IpReservationIn(BaseModel):
    model_config = _COMMON_CFG
    # An address kept for later (#246): a leaf, referenced by nothing.
    network_ref: _Ref
    ip: _Ipv4
    note: str


class SiteVpnIn(BaseModel):
    model_config = _COMMON_CFG
    # No `_ref` — site-VPNs are leaf records (nothing else references
    # them). Both endpoints point at sites via the doc-local site refs.
    site_a_ref: _Ref
    site_b_ref: _Ref
    ip_a: Annotated[str, schema_doc.VPN_ENDPOINT]
    ip_b: Annotated[str, schema_doc.VPN_ENDPOINT]


class OverlayIn(BaseModel):
    model_config = _COMMON_CFG
    ref: _Ref = Field(alias="_ref")
    name: str
    provider: str
    # Defaults so a document written before the field existed still
    # imports cleanly, exactly as HostIn.kind does.
    topology: Annotated[str, enum_of(_m.ALLOWED_OVERLAY_TOPOLOGIES)] = "mesh"
    description: Optional[str] = None
    subnet: Annotated[Optional[str], schema_doc.IPV4_CIDR.but(blank_ok=True)] = None
    network_ref: Optional[_Ref] = None


class OverlayMemberIn(BaseModel):
    model_config = _COMMON_CFG
    # A `_ref` because routes name their advertising router.
    ref: _Ref = Field(alias="_ref")
    overlay_ref: _Ref
    # Null for a personal device that is not in the host inventory.
    host_ref: Optional[_Ref] = None
    # Or an appliance (#401), never both. Absent in older documents.
    appliance_ref: Optional[_Ref] = None
    name: str
    kind: Annotated[str, enum_of(_m.ALLOWED_OVERLAY_MEMBER_KINDS)] = "unknown"
    overlay_ip: _Ipv4OrBlank = None
    is_router: bool = False
    connected: bool = False
    last_seen: Optional[_m.LastSeen] = None
    client_version: Optional[str] = None


    @field_validator("last_seen", mode="before")
    @classmethod
    def _blank_is_never(cls, v):
        return None if v == "" else v


class OverlayRouteIn(BaseModel):
    model_config = _COMMON_CFG
    # No `_ref` — routes are leaf records.
    overlay_ref: _Ref
    subnet: _Ipv4Cidr
    # What the route exposes (#343); absent in older documents.
    name: Optional[str] = None
    site_ref: _Ref
    # Null for a summary route (the advertised CIDR is a supernet of the
    # site's real networks rather than one of them).
    network_ref: Optional[_Ref] = None
    router_member_ref: _Ref
    metric: Int = 9999
    masquerade: bool = True
    enabled: bool = True


class ApplianceAddressIn(BaseModel):
    """An appliance's address besides its management one (#624)."""
    model_config = _COMMON_CFG
    network_ref: _Ref
    ip: _IpAny
    port_ref: Optional[_Ref] = None


class ApplianceIn(BaseModel):
    model_config = _COMMON_CFG
    ref: _Ref = Field(alias="_ref")
    kind: Annotated[str, enum_of(_m.ALLOWED_APPLIANCE_KINDS)]
    name: str
    model: Optional[str] = None
    description: Optional[str] = None
    site_ref: _Ref
    management_ip: Optional[_IpAny] = None
    management_mac: Optional[_Mac] = None
    management_network_ref: Optional[_Ref] = None
    # Absent in documents from before #624.
    addresses: List[ApplianceAddressIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    # Missing (or null) in a document before #529 = managed.
    managed: bool = True

    @field_validator("managed", mode="before")
    @classmethod
    def _managed_defaults_true(cls, v):
        return True if v is None else v

    # The PoE an access point needs (#583); absent in older documents.
    poe_needed: Optional[Annotated[str, enum_of(_m.ALLOWED_POE_NEEDS)]] = None
    # The access point it is uplinked to over the air (#580); absent in older
    # documents.
    wireless_uplink_ref: Optional[_Ref] = None
    # A router or a switch that runs as a VM (#584), on hosts: its eligible
    # nodes and the current one, as a VM's. Absent in older documents.
    virtual: bool = False
    parent_refs: List[_Ref] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    parent_ref: Optional[_Ref] = None
    # A router that is an access point too (#630); absent in older documents.
    integrated_ap: bool = False
    # A virtual network's ranges, and the virtual network another cloud
    # component is in (#717); absent in older documents.
    ranges: Optional[Annotated[List[_Ipv4Cidr], MaxLen(_m.CLOUD_RANGES_MAX), FailFast()]] = None
    cloud_network_ref: Optional[_Ref] = None
    # The Wifis it broadcasts: an access point, or a router with
    # `integrated_ap`.
    wifi_refs: List[_Ref] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    # Generic external-ownership tag (round-tripped verbatim).
    external_source: Optional[str] = None
    external_id: Optional[str] = None
    # Front-panel drawing, validated like on the CRUD path (port NUMBERS, so
    # it survives the remapping of every id).
    panel_layout: Optional[PanelLayout] = None


class AppliancePortIn(BaseModel):
    model_config = _COMMON_CFG
    ref: _Ref = Field(alias="_ref")
    appliance_ref: _Ref
    number: Int
    # #519: absent (a document from before it) = the number, as the upgrade
    # did — `printed_or_number` resolves it; an explicit null stays none.
    printed_number: Optional[PortNumber] = None
    # #636: absent in older documents = none.
    number_prefix: PortPrefix = ""
    label: Optional[str] = None
    speed: Optional[Annotated[str, enum_of(_m.ALLOWED_PORT_SPEEDS)]] = None
    media: Optional[Annotated[str, enum_of(_m.ALLOWED_PORT_MEDIA)]] = None
    poe: bool = False
    # #583: absent in older documents = the standard is not recorded.
    poe_standard: Optional[Annotated[str, enum_of(_m.ALLOWED_POE_STANDARDS)]] = None
    # #634: absent in older documents = the port takes no PoE.
    poe_needed: Optional[Annotated[str, enum_of(_m.ALLOWED_POE_NEEDS)]] = None
    role: Annotated[str, enum_of(ALLOWED_PORT_ROLES)] = "access"
    # #632: absent in older documents = not recorded.
    untagged_vlan: Optional[Int] = None
    tagged_vlans: Annotated[Optional[str], schema_doc.VLAN_RANGES.but(blank_ok=True)] = None
    # A virtual appliance's port (#584): its MAC and the bridges it is on.
    mac: Optional[_Mac] = None
    bridge_refs: List[_Ref] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)

    def printed_or_number(self, appliance_kind: Optional[str]) -> Optional[int]:
        if "printed_number" in self.model_fields_set:
            return self.printed_number
        if appliance_kind == "ap" and self.number == AP_UPLINK_PORT_NUMBER and self.role == "uplink":
            return None
        return self.number


class InLineDeviceIn(BaseModel):
    """What sits in the middle of a cable or of a line (#749)."""
    model_config = _COMMON_CFG
    ref: _Ref = Field(alias="_ref")
    site_ref: _Ref
    kind: Annotated[str, enum_of(_m.ALLOWED_IN_LINE_KINDS)]
    name: str
    model: Optional[str] = None
    description: Optional[str] = None
    positions: Int = 1
    poe_standard: Optional[Annotated[str, enum_of(_m.ALLOWED_POE_STANDARDS)]] = None


class PathStepRefIn(BaseModel):
    """One of them on a path, which goes from the end its row names first, or
    from our end of a line. Missing in an older document."""
    model_config = _COMMON_CFG
    device_ref: _Ref
    position: Optional[Int] = None


_PathIn = Annotated[List[PathStepRefIn], MaxLen(_m.PATH_MAX), FailFast()]


class UplinkIn(BaseModel):
    """The Internet line of a WAN port (#361) or of a host's interface
    (#597), exactly one of the two; the API's rules, by `UplinkWrite`."""
    model_config = _COMMON_CFG
    # Named by its public addresses (#610); missing in an older document.
    ref: Optional[_Ref] = Field(default=None, alias="_ref")
    port_ref: Optional[_Ref] = None
    interface_ref: Optional[_Ref] = None
    kind: Annotated[str, enum_of(_m.ALLOWED_UPLINK_KINDS)]
    role: Annotated[str, enum_of(_m.ALLOWED_UPLINK_ROLES)] = UPLINK_ROLE_DEFAULT
    carrier: Optional[str] = None
    # Before #610, no longer exported.
    public_address: _OldAddress = Field(default=None, max_length=SUBNET_MAX)
    download_mbps: Optional[Float] = None
    upload_mbps: Optional[Float] = None
    path: _PathIn = Field(default_factory=list)

    @model_validator(mode="after")
    def _as_the_api(self):
        own = {"ref", "port_ref", "interface_ref", "public_address", "path"}
        clean = UplinkWrite.model_validate(self.model_dump(exclude=own))
        for k, v in clean.model_dump(exclude={"public_address", "public_addresses", "path"}).items():
            object.__setattr__(self, k, v)
        return self


class PublicAddressIn(BaseModel):
    """A public address (#610): at a site or on a line, exactly one of the
    two, and on an interface, a VIP, an appliance's port or a cloud component,
    at most one."""
    model_config = _COMMON_CFG
    # No `_ref` — leaf record.
    address: Annotated[str, schema_doc.PUBLIC_ADDRESS_IMPORTED] = Field(max_length=SUBNET_MAX)
    site_ref: Optional[_Ref] = None
    uplink_ref: Optional[_Ref] = None
    interface_ref: Optional[_Ref] = None
    vip_ref: Optional[_Ref] = None
    port_ref: Optional[_Ref] = None
    appliance_ref: Optional[_Ref] = None
    description: Optional[str] = Field(default=None, max_length=DESCRIPTION_MAX)


class ApplianceLinkIn(BaseModel):
    model_config = _COMMON_CFG
    # No `_ref` — links are leaf records. Exactly one peer (validated below).
    port_ref: _Ref
    peer_port_ref: Optional[_Ref] = None
    peer_interface_ref: Optional[_Ref] = None
    path: _PathIn = Field(default_factory=list)


class HostLinkIn(BaseModel):
    model_config = _COMMON_CFG
    # No `_ref` — leaf record. A cable between two host interfaces (#74).
    interface_a_ref: _Ref
    interface_b_ref: _Ref
    path: _PathIn = Field(default_factory=list)


class InterfaceBridgeIn(BaseModel):
    model_config = _COMMON_CFG
    # No `_ref` — leaf record. A VM interface attached to a bridge interface on
    # one of its parent nodes (#75).
    vm_interface_ref: _Ref
    bridge_interface_ref: _Ref


class BondIn(BaseModel):
    model_config = _COMMON_CFG
    ref: _Ref = Field(alias="_ref")
    name: str
    mode: Annotated[str, enum_of(ALLOWED_BOND_MODES)] = "lacp"
    # Exactly one parent (validated below). Members are port_refs (appliance
    # bond) or interface_refs (host bond), matching the parent.
    appliance_ref: Optional[_Ref] = None
    host_ref: Optional[_Ref] = None
    member_refs: List[_Ref] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    # Host bonds: the `_ref` of the bond's device interface (`bond0`, the
    # row carrying the bond's network + IP), exported as an ordinary
    # interface. Optional — documents from before the device row existed
    # have none, and the importer then creates an IP-less one.
    interface_ref: Optional[_Ref] = None


class PageIn(BaseModel):
    model_config = _COMMON_CFG
    # What a link in another page's body names (`ipmaze:page/pg_0`).
    ref: _Ref = Field(alias="_ref")
    title: str
    # Its links to records name refs of this document (`page_links.py`).
    body: str = ""


class ImportPayload(BaseModel):
    model_config = _COMMON_CFG
    schema_id: _Ref = Field(alias="$schema")
    exported_at: Optional[str] = None
    exported_by: Optional[str] = None
    sites: List[SiteIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    wifis: List[WifiIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    # The scope's Wi-Fi vault (#351): present = every Wi-Fi password in the
    # document is an envelope, readable only with the original passphrase.
    wifi_vault: Optional[WifiVaultParams] = None
    labels: List[LabelIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    clusters: List[ClusterIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    networks: List[NetworkIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    hosts: List[HostIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    interfaces: List[InterfaceIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    vips: List[VipIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    ip_reservations: List[IpReservationIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    site_vpns: List[SiteVpnIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    appliances: List[ApplianceIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    appliance_ports: List[AppliancePortIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    in_line_devices: List[InLineDeviceIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    appliance_links: List[ApplianceLinkIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    uplinks: List[UplinkIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    public_addresses: List[PublicAddressIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    host_links: List[HostLinkIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    interface_bridges: List[InterfaceBridgeIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    bonds: List[BondIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    overlays: List[OverlayIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    overlay_members: List[OverlayMemberIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    overlay_routes: List[OverlayRouteIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)
    pages: List[PageIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX, fail_fast=True)


_reader = DocumentReader(ImportPayload)


class _ImportRequest(Request):
    async def json(self) -> ImportPayload:
        body = await self.body()
        # Nothing reads it again: it goes with the parsing, not with the import.
        self._body = b""
        return await run_in_threadpool(_reader.read, body, MAX_IMPORT_ROWS)


class _TransferRoute(APIRoute):
    """Hands an import that has its turn (`BodySizeLimitMiddleware`) to
    `DocumentReader` instead of `json.loads`. Any other request is one that
    will be refused, within the ordinary body limit: FastAPI's own way."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            if not request.scope.get(IMPORT_TURN):
                return await handler(request)
            try:
                return await handler(_ImportRequest(request.scope, request.receive))
            except StarletteHTTPException as e:
                # FastAPI answers 400 for whatever else reading a body raises.
                if isinstance(e.__cause__, RequestValidationError):
                    raise e.__cause__ from None
                raise

        return handle


router.route_class = _TransferRoute


# =====================================================================
#  EXPORT
# =====================================================================

def _iso_utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


@router.get("/api/export")
def export_all(
    request: Request,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Dump everything in the caller's CURRENT scope as a JSON document.

    Personal scope exports the caller's personal (tenant_id NULL) data;
    tenant scope exports that tenant's data. The document contains NO
    database IDs: relationships are encoded via local `_ref` strings
    (prefixed by entity type) that are only meaningful inside the document.
    Re-importing the document creates fresh entities with fresh UUIDs."""
    # Tenant scope: full backup is an admin-only operation. This also blocks
    # service-account (manager/viewer) tokens, which never hold ROLE_ADMIN.
    # Personal scope (tenant_id None) stays open to the owning user. Once all
    # its admins are being deleted any member may, from the browser (#681):
    # nobody else can take the data out before it goes.
    if ctx.tenant_id is not None and ctx.role != ROLE_ADMIN and (
        is_token_call(request.headers.get("authorization"))
        or not closing_workspaces(session, [ctx.tenant_id])
    ):
        raise api_error("transfer_admin_only")

    # One moment of the workspace: a change made between two reads could leave
    # a row without the one it points at, which import refuses.
    read_snapshot(session)
    sites = session.exec(
        scope_list(select(Site), Site, ctx).order_by(Site.created_at)
    ).all()
    wifis = session.exec(
        scope_list(select(Wifi), Wifi, ctx).order_by(Wifi.created_at)
    ).all()
    labels = session.exec(
        scope_list(select(Label), Label, ctx).order_by(Label.created_at)
    ).all()
    clusters = session.exec(
        scope_list(select(Cluster), Cluster, ctx).order_by(Cluster.created_at)
    ).all()
    networks = session.exec(
        scope_list(select(Network), Network, ctx).order_by(Network.created_at)
    ).all()
    hosts = session.exec(
        scope_list(select(Host), Host, ctx).order_by(Host.created_at)
    ).all()
    interfaces = session.exec(
        scope_list(select(Interface), Interface, ctx).order_by(Interface.created_at)
    ).all()
    wifis_of, _ = network_wifi_links(session, ctx)
    aps_of = interface_ap_ids(session, [i.id for i in interfaces if i.wifi_id is not None])
    vips = session.exec(
        scope_list(select(Vip), Vip, ctx).order_by(Vip.created_at)
    ).all()
    vip_routers = vip_router_ids(session, [v.id for v in vips])
    ip_reservations = session.exec(
        scope_list(select(IpReservation), IpReservation, ctx).order_by(IpReservation.created_at)
    ).all()
    site_vpns = session.exec(
        scope_list(select(SiteVpn), SiteVpn, ctx).order_by(SiteVpn.created_at)
    ).all()
    overlays = session.exec(
        scope_list(select(Overlay), Overlay, ctx).order_by(Overlay.created_at)
    ).all()
    overlay_members = session.exec(
        scope_list(select(OverlayMember), OverlayMember, ctx).order_by(
            OverlayMember.created_at
        )
    ).all()
    overlay_routes = session.exec(
        scope_list(select(OverlayRoute), OverlayRoute, ctx).order_by(
            OverlayRoute.created_at
        )
    ).all()
    appliances = session.exec(
        scope_list(select(NetworkAppliance), NetworkAppliance, ctx).order_by(
            NetworkAppliance.created_at
        )
    ).all()
    ports = session.exec(
        scope_list(select(AppliancePort), AppliancePort, ctx).order_by(
            AppliancePort.created_at
        )
    ).all()
    uplinks = session.exec(
        scope_list(select(Uplink), Uplink, ctx).order_by(Uplink.created_at)
    ).all()
    # The two an upgrade made of one old value have the same time.
    public_addresses = session.exec(
        scope_list(select(PublicAddress), PublicAddress, ctx).order_by(
            PublicAddress.created_at, PublicAddress.address, PublicAddress.id
        )
    ).all()
    pages = session.exec(
        scope_list(select(Page), Page, ctx).order_by(Page.created_at, Page.id)
    ).all()
    links = session.exec(
        scope_list(select(ApplianceLink), ApplianceLink, ctx).order_by(
            ApplianceLink.created_at
        )
    ).all()
    host_links = session.exec(
        scope_list(select(HostLink), HostLink, ctx).order_by(HostLink.created_at)
    ).all()
    in_line_devices = session.exec(
        scope_list(select(InLineDevice), InLineDevice, ctx).order_by(InLineDevice.created_at, InLineDevice.id)
    ).all()
    interface_bridges = session.exec(
        scope_list(select(InterfaceBridge), InterfaceBridge, ctx).order_by(
            InterfaceBridge.created_at
        )
    ).all()
    bonds = session.exec(
        scope_list(select(Bond), Bond, ctx).order_by(Bond.created_at)
    ).all()

    # Real-UUID -> document-local ref map, per entity type.
    site_ref = {s.id: f"s_{i}" for i, s in enumerate(sites)}
    wifi_ref = {w.id: f"w_{i}" for i, w in enumerate(wifis)}
    label_ref = {l.id: f"l_{i}" for i, l in enumerate(labels)}
    cluster_ref = {c.id: f"c_{i}" for i, c in enumerate(clusters)}
    network_ref = {n.id: f"n_{i}" for i, n in enumerate(networks)}
    host_ref = {h.id: f"h_{i}" for i, h in enumerate(hosts)}
    overlay_ref = {o.id: f"o_{i}" for i, o in enumerate(overlays)}
    # Members gain a ref so routes can name their advertising router.
    overlay_member_ref = {
        m.id: f"om_{i}" for i, m in enumerate(overlay_members)
    }
    # Interfaces gain a ref so appliance links can target them.
    interface_ref = {iface.id: f"if_{i}" for i, iface in enumerate(interfaces)}
    appliance_ref = {a.id: f"ap_{i}" for i, a in enumerate(appliances)}
    port_ref = {p.id: f"port_{i}" for i, p in enumerate(ports)}
    # Lines and VIPs gain a ref so public addresses can name them (#610).
    uplink_ref = {u.id: f"u_{i}" for i, u in enumerate(uplinks)}
    vip_ref = {v.id: f"v_{i}" for i, v in enumerate(vips)}
    in_line_ref = {d.id: f"il_{i}" for i, d in enumerate(in_line_devices)}
    paths = {
        cable_id: [{"device_ref": in_line_ref[step.device_id], "position": step.position} for step in path]
        for model, rows in ((ApplianceLink, links), (HostLink, host_links), (Uplink, uplinks))
        for cable_id, path in load_paths(session, model, [row.id for row in rows]).items()
    }
    bond_ref = {b.id: f"b_{i}" for i, b in enumerate(bonds)}
    page_ref = {p.id: f"pg_{i}" for i, p in enumerate(pages)}
    linked = {
        "site": site_ref, "network": network_ref, "host": host_ref, "appliance": appliance_ref,
        "vip": vip_ref, "cluster": cluster_ref, "wifi": wifi_ref, "page": page_ref,
        "in-line-device": in_line_ref,
    }

    # Member refs per bond, in BOND ORDER (bond_order, NULLs — rows bonded
    # before the column existed — last, then port number / name, ip), so the
    # importer can restore positions from list index alone.
    bond_member_refs: dict[UUID, list[str]] = {b.id: [] for b in bonds}
    appliance_bond_ids = [b.id for b in bonds if b.appliance_id is not None]
    host_bond_ids = [b.id for b in bonds if b.host_id is not None]
    if appliance_bond_ids:
        for p in session.exec(
            select(AppliancePort)
            .where(ids_in(session, AppliancePort.bond_id, appliance_bond_ids))
            .order_by(
                AppliancePort.bond_order.asc().nulls_last(),
                AppliancePort.number,
            )
        ).all():
            if p.bond_id in bond_member_refs and p.id in port_ref:
                bond_member_refs[p.bond_id].append(port_ref[p.id])
    if host_bond_ids:
        for iface in session.exec(
            select(Interface)
            .where(ids_in(session, Interface.bond_id, host_bond_ids))
            .order_by(
                Interface.bond_order.asc().nulls_last(),
                Interface.name,
                Interface.ip,
            )
        ).all():
            if iface.bond_id in bond_member_refs and iface.id in interface_ref:
                bond_member_refs[iface.bond_id].append(interface_ref[iface.id])

    # Device interface per host bond (`represents_bond_id`), as its doc ref.
    bond_device_ref: dict[UUID, str] = {}
    if host_bond_ids:
        for iface in session.exec(
            select(Interface).where(ids_in(session, Interface.represents_bond_id, host_bond_ids))
        ).all():
            if iface.id in interface_ref:
                bond_device_ref[iface.represents_bond_id] = interface_ref[iface.id]

    # Pre-fetch all ApplianceWifi rows in one go (mirrors host_label_refs).
    appliance_wifi_refs: dict[UUID, list[str]] = {a.id: [] for a in appliances}
    if appliances:
        aw_rows = session.exec(
            select(ApplianceWifi).where(
                ids_in(session, ApplianceWifi.appliance_id, [a.id for a in appliances])
            )
        ).all()
        for r in aw_rows:
            if r.appliance_id in appliance_wifi_refs and r.wifi_id in wifi_ref:
                appliance_wifi_refs[r.appliance_id].append(wifi_ref[r.wifi_id])

    appliance_addresses = load_appliance_addresses(session, [a.id for a in appliances])
    appliance_nodes = load_parent_ids(session, [a.id for a in appliances])
    port_bridges = load_port_bridges(session, [a.id for a in appliances])

    scan_ignores: dict[UUID, list[dict]] = defaultdict(list)
    for i in session.exec(scope_list(
        select(NetworkScanIgnore).join(Network, Network.id == NetworkScanIgnore.network_id), Network, ctx,
    )).all():
        scan_ignores[i.network_id].append({"mac": i.mac, "ip": i.ip, "note": i.note})
    for ignored in scan_ignores.values():
        ignored.sort(key=lambda i: (i["mac"] or "", i["ip"] or ""))

    # Pre-fetch all HostLabel rows in one go.
    host_label_refs: dict[UUID, list[str]] = {h.id: [] for h in hosts}
    if hosts:
        host_ids = [h.id for h in hosts]
        hl_rows = session.exec(
            select(HostLabel).where(ids_in(session, HostLabel.host_id, host_ids))
        ).all()
        for r in hl_rows:
            if r.host_id in host_label_refs and r.label_id in label_ref:
                host_label_refs[r.host_id].append(label_ref[r.label_id])

    # Pre-fetch the eligible HA parent set per VM (#69), as host refs.
    host_parent_refs: dict[UUID, list[str]] = {h.id: [] for h in hosts}
    if hosts:
        hp_rows = session.exec(
            select(HostParent).where(ids_in(session, HostParent.vm_host_id, host_ids))
        ).all()
        for r in hp_rows:
            if r.vm_host_id in host_parent_refs and r.parent_host_id in host_ref:
                host_parent_refs[r.vm_host_id].append(host_ref[r.parent_host_id])

    result = {
        "$schema": SCHEMA_ID,
        "exported_at": _iso_utc_now(),
        "exported_by": ctx.username,
        "sites": [
            {
                "_ref": site_ref[s.id],
                "name": s.name,
                "description": s.description,
                "latitude": s.latitude,
                "longitude": s.longitude,
                "image_base64": s.image_base64,
                "icon_emoji": s.icon_emoji,
                "download_mbps": s.download_mbps,
                "upload_mbps": s.upload_mbps,
                "speedtest_expected": s.speedtest_expected,
                "cloud": s.cloud,
                "region": s.region,
                "zone": s.zone,
                "color": s.color,
            }
            for s in sites
        ],
        # Encrypted passwords travel as they are stored, with what a browser
        # needs to derive the key again (#351). Never the passphrase.
        "wifi_vault": get_vault(session, ctx),
        "wifis": [
            {
                "_ref": wifi_ref[w.id],
                "ssid": w.ssid,
                "description": w.description,
                "password": w.password,
                "band": w.band,
                "security": w.security,
            }
            for w in wifis
        ],
        "labels": [
            {
                "_ref": label_ref[l.id],
                "name": l.name,
                "description": l.description,
            }
            for l in labels
        ],
        "clusters": [
            {
                "_ref": cluster_ref[c.id],
                "name": c.name,
                "description": c.description,
            }
            for c in clusters
        ],
        "networks": [
            {
                "_ref": network_ref[n.id],
                "subnet": n.subnet,
                "description": n.description,
                "gateway": n.gateway,
                "dhcp_start": n.dhcp_start,
                "dhcp_end": n.dhcp_end,
                "dhcp_dns": n.dhcp_dns,
                "vlan": n.vlan,
                "kind": n.kind,
                "site_ref": site_ref.get(n.site_id) if n.site_id else None,
                "wifi_refs": sorted(wifi_ref[w] for w in wifis_of[n.id] if w in wifi_ref),
                "cloud_network_ref": appliance_ref.get(n.cloud_network_id),
                "way_out_ref": appliance_ref.get(n.way_out_id),
                "no_way_out": n.no_way_out,
                "scan_ignores_pool": n.scan_ignores_pool,
                "scan_ignores": scan_ignores[n.id],
                "external_source": n.external_source,
                "external_id": n.external_id,
            }
            for n in networks
        ],
        "hosts": [
            {
                "_ref": host_ref[h.id],
                "hostname": h.hostname,
                "description": h.description,
                "kind": h.kind,
                "role": h.role,
                "ssh_options": h.ssh_options,
                "label_refs": sorted(host_label_refs.get(h.id, [])),
                "cluster_ref": cluster_ref.get(h.cluster_id) if h.cluster_id else None,
                "parent_host_ref": host_ref.get(h.parent_host_id)
                if h.parent_host_id
                else None,
                "parent_host_refs": sorted(host_parent_refs.get(h.id, [])),
                "external_source": h.external_source,
                "external_id": h.external_id,
            }
            for h in hosts
        ],
        "interfaces": [
            {
                "_ref": interface_ref[i.id],
                "name": i.name,
                "ip": i.ip,
                "mac": i.mac,
                "tagged": bool(i.tagged),
                "addressing": i.addressing,
                "poe_needed": i.poe_needed,
                "media": i.media,
                "speed": i.speed,
                "host_ref": host_ref.get(i.host_id),
                "network_ref": network_ref.get(i.network_id),
                "bridged_to_ref": interface_ref.get(i.bridged_to_interface_id)
                if i.bridged_to_interface_id
                else None,
                "position": i.position,
                "wifi_ref": wifi_ref.get(i.wifi_id) if i.wifi_id else None,
                "wifi_ap_refs": sorted(appliance_ref[a] for a in aps_of.get(i.id, []) if a in appliance_ref),
            }
            for i in interfaces
        ],
        "vips": [
            {
                "_ref": vip_ref[v.id],
                "hostname": v.hostname,
                "description": v.description,
                "ip": v.ip,
                "mac": v.mac,
                "network_ref": network_ref.get(v.network_id),
                "cluster_ref": cluster_ref.get(v.cluster_id) if v.cluster_id else None,
                "appliance_refs": sorted(appliance_ref[a] for a in vip_routers.get(v.id, []) if a in appliance_ref),
                "external_source": v.external_source,
                "external_id": v.external_id,
            }
            for v in vips
        ],
        "ip_reservations": [
            {"network_ref": network_ref.get(r.network_id), "ip": r.ip, "note": r.note}
            for r in ip_reservations
        ],
        "site_vpns": [
            {
                "site_a_ref": site_ref.get(t.site_a_id),
                "site_b_ref": site_ref.get(t.site_b_id),
                "ip_a": t.ip_a,
                "ip_b": t.ip_b,
            }
            for t in site_vpns
        ],
        # `external_source` / `external_id` are deliberately NOT exported:
        # an import creates rows owned by the importing user, so a
        # re-imported overlay is a manual copy no integration will claim.
        "overlays": [
            {
                "_ref": overlay_ref[o.id],
                "name": o.name,
                "provider": o.provider,
                "topology": o.topology,
                "description": o.description,
                "subnet": o.subnet,
                "network_ref": network_ref.get(o.network_id)
                if o.network_id
                else None,
            }
            for o in overlays
        ],
        "overlay_members": [
            {
                "_ref": overlay_member_ref[m.id],
                "overlay_ref": overlay_ref[m.overlay_id],
                "host_ref": host_ref.get(m.host_id) if m.host_id else None,
                "appliance_ref": appliance_ref.get(m.appliance_id) if m.appliance_id else None,
                "name": m.name,
                "kind": m.kind,
                "overlay_ip": m.overlay_ip,
                "is_router": m.is_router,
                "connected": m.connected,
                "last_seen": m.last_seen.isoformat() if m.last_seen else None,
                "client_version": m.client_version,
            }
            for m in overlay_members
        ],
        "overlay_routes": [
            {
                "overlay_ref": overlay_ref[r.overlay_id],
                "subnet": r.subnet,
                "name": r.name,
                "site_ref": site_ref.get(r.site_id),
                "network_ref": network_ref.get(r.network_id)
                if r.network_id
                else None,
                "router_member_ref": overlay_member_ref[r.router_member_id],
                "metric": r.metric,
                "masquerade": r.masquerade,
                "enabled": r.enabled,
            }
            for r in overlay_routes
        ],
        "appliances": [
            {
                "_ref": appliance_ref[a.id],
                "kind": a.kind,
                "name": a.name,
                "model": a.model,
                "description": a.description,
                "site_ref": site_ref.get(a.site_id),
                "management_ip": a.management_ip,
                "management_mac": a.management_mac,
                "management_network_ref": network_ref.get(a.management_network_id)
                if a.management_network_id
                else None,
                "addresses": [
                    {
                        "network_ref": network_ref[x.network_id],
                        "ip": x.ip,
                        "port_ref": port_ref.get(x.port_id) if x.port_id else None,
                    }
                    for x in appliance_addresses.get(a.id, ())
                    if x.network_id in network_ref
                ],
                "managed": a.managed,
                "poe_needed": a.poe_needed,
                "wireless_uplink_ref": appliance_ref.get(a.wireless_uplink_id),
                "virtual": a.virtual,
                "parent_refs": [host_ref[n] for n in appliance_nodes.get(a.id, ()) if n in host_ref],
                "parent_ref": host_ref.get(a.parent_host_id),
                "integrated_ap": a.integrated_ap,
                "ranges": a.ranges,
                "cloud_network_ref": appliance_ref.get(a.cloud_network_id),
                "wifi_refs": sorted(appliance_wifi_refs.get(a.id, [])),
                "external_source": a.external_source,
                "external_id": a.external_id,
                "panel_layout": a.panel_layout,
            }
            for a in appliances
        ],
        "appliance_ports": [
            {
                "_ref": port_ref[p.id],
                "appliance_ref": appliance_ref.get(p.appliance_id),
                "number": p.number,
                "printed_number": p.printed_number,
                "number_prefix": p.number_prefix,
                "label": p.label,
                "speed": p.speed,
                "media": p.media,
                "poe": bool(p.poe),
                "poe_standard": p.poe_standard,
                "poe_needed": p.poe_needed,
                "role": p.role,
                "untagged_vlan": p.untagged_vlan,
                "tagged_vlans": p.tagged_vlans,
                "mac": p.mac,
                "bridge_refs": [
                    interface_ref[b.interface_id] for b in port_bridges.get(p.id, ()) if b.interface_id in interface_ref
                ],
            }
            for p in ports
        ],
        "uplinks": [
            {
                "_ref": uplink_ref[u.id],
                "port_ref": port_ref.get(u.port_id),
                "interface_ref": interface_ref.get(u.interface_id),
                "kind": u.kind,
                "role": u.role,
                "carrier": u.carrier,
                "download_mbps": u.download_mbps,
                "upload_mbps": u.upload_mbps,
                "path": paths.get(u.id, []),
            }
            for u in uplinks
            if u.port_id in port_ref or u.interface_id in interface_ref
        ],
        "public_addresses": [
            {
                "address": a.address,
                "site_ref": site_ref.get(a.site_id),
                "uplink_ref": uplink_ref.get(a.uplink_id),
                "interface_ref": interface_ref.get(a.interface_id),
                "vip_ref": vip_ref.get(a.vip_id),
                "port_ref": port_ref.get(a.port_id),
                "appliance_ref": appliance_ref.get(a.appliance_id),
                "description": a.description,
            }
            for a in public_addresses
        ],
        "in_line_devices": [
            {
                "_ref": in_line_ref[d.id],
                "site_ref": site_ref[d.site_id],
                "kind": d.kind,
                "name": d.name,
                "model": d.model,
                "description": d.description,
                "positions": d.positions,
                "poe_standard": d.poe_standard,
            }
            for d in in_line_devices
        ],
        "appliance_links": [
            {
                "port_ref": port_ref.get(l.port_id),
                "peer_port_ref": port_ref.get(l.peer_port_id)
                if l.peer_port_id
                else None,
                "peer_interface_ref": interface_ref.get(l.peer_interface_id)
                if l.peer_interface_id
                else None,
                "path": paths.get(l.id, []),
            }
            for l in links
        ],
        "host_links": [
            {
                "interface_a_ref": interface_ref[hl.interface_a_id],
                "interface_b_ref": interface_ref[hl.interface_b_id],
                "path": paths.get(hl.id, []),
            }
            for hl in host_links
            # Only when both endpoints have refs (they always should, since
            # every interface gets one — guard kept for safety).
            if hl.interface_a_id in interface_ref
            and hl.interface_b_id in interface_ref
        ],
        "interface_bridges": [
            {
                "vm_interface_ref": interface_ref[ib.vm_interface_id],
                "bridge_interface_ref": interface_ref[ib.bridge_interface_id],
            }
            for ib in interface_bridges
            if ib.vm_interface_id in interface_ref
            and ib.bridge_interface_id in interface_ref
        ],
        "bonds": [
            {
                "_ref": bond_ref[b.id],
                "name": b.name,
                "mode": b.mode,
                "appliance_ref": appliance_ref.get(b.appliance_id)
                if b.appliance_id
                else None,
                "host_ref": host_ref.get(b.host_id) if b.host_id else None,
                "member_refs": bond_member_refs.get(b.id, []),
                "interface_ref": bond_device_ref.get(b.id),
            }
            for b in bonds
        ],
        "pages": [
            {"_ref": page_ref[p.id], "title": p.title, "body": to_refs(p.body, linked)}
            for p in pages
        ],
    }

    # The snapshot ends here, not when the client has downloaded the answer:
    # on SQLite the writers are waiting.
    session.commit()

    # Tenant-scope exports are audited (security event; counts in metadata).
    # Personal-scope exports are not audited. GET has no commit of its own, so
    # we commit the lone audit row explicitly.
    if ctx.tenant_id is not None:
        actor_user_id, actor_token_id, actor_label = actor_from_ctx(ctx)
        record_audit(
            session,
            category="security",
            action="data.export",
            tenant_id=ctx.tenant_id,
            actor_user_id=actor_user_id,
            actor_token_id=actor_token_id,
            actor_label=actor_label,
            metadata={
                "sites": len(sites),
                "networks": len(networks),
                "hosts": len(hosts),
                "appliances": len(appliances),
            },
            **request_fields(request),
        )
        request.state.audit_handled = True
        session.commit()

    return result


# =====================================================================
#  IMPORT
# =====================================================================

# Why an older document's overlay range can't become a mesh network. The
# SAME rule as the #343 migration's `_BLOCKERS`
# (alembic/versions/20261108_1200_a7c8b7d78edf_mesh_networks.py), over the
# document instead of the tables: a migration is a frozen snapshot and must
# not import app code, so the two are kept in step by hand — change one,
# change both. A mesh range holds peers' interfaces only (M10).
def _mesh_blockers(payload: "ImportPayload"):
    """`ref -> [reasons]` for the document. The rows are indexed ONCE: a
    check that scanned the document per network made a document of a few
    thousand legacy overlays cost seconds (#445)."""
    overlay_uses = Counter(o.network_ref for o in payload.overlays)
    on_vip = {v.network_ref for v in payload.vips}
    on_management = {a.management_network_ref for a in payload.appliances}
    on_appliance = {x.network_ref for a in payload.appliances for x in a.addresses}
    on_reservation = {r.network_ref for r in payload.ip_reservations}
    on_dhcp = {i.network_ref for i in payload.interfaces if i.addressing in ("dhcp", "reserved")}
    on_wifi = {i.network_ref for i in payload.interfaces if i.wifi_ref is not None}

    def blockers(ref: str) -> list[str]:
        checks = [
            ("more than one overlay uses it", overlay_uses[ref] > 1),
            ("a VIP is on it", ref in on_vip),
            ("an appliance's management address is on it", ref in on_management),
            ("an appliance's address is on it", ref in on_appliance),
            ("an address is reserved on it", ref in on_reservation),
            ("a DHCP interface is on it", ref in on_dhcp),
            ("a Wi-Fi client is on it", ref in on_wifi),
        ]
        return [reason for reason, hit in checks if hit]

    return blockers


def _follow_mesh_subnet(overlay: "OverlayIn", network: "NetworkIn") -> None:
    """An overlay's subnet is its mesh network's: when the document says
    otherwise, the network wins (as in the migration, M12) and it is logged."""
    if overlay.subnet != network.subnet:
        log.warning(
            "import: overlay %r subnet %s replaced by its mesh network's %s",
            overlay.name, overlay.subnet, network.subnet,
        )
        overlay.subnet = network.subnet


def _resolve_network_kinds(payload: "ImportPayload") -> None:
    """Give every network of the document its kind (#343). A network that
    says nothing (a document from before mesh networks) is a site network,
    unless an overlay points at it and it is clean: then it becomes the
    overlay's mesh network exactly as the migration converts it — no site,
    gateway, DHCP, VLAN or Wi-Fi, routes no longer pointing at it, and the
    network's subnet wins over the overlay's. Anything else stays a site
    network, still linked (a legacy link, M12)."""
    overlays_by_network: dict[str, list] = {}
    for o in payload.overlays:
        if o.network_ref is not None:
            overlays_by_network.setdefault(o.network_ref, []).append(o)
    routes_by_network: dict[str, list] = {}
    for r in payload.overlay_routes:
        if r.network_ref is not None:
            routes_by_network.setdefault(r.network_ref, []).append(r)
    mesh_blockers = _mesh_blockers(payload)
    for n in payload.networks:
        if n.kind is not None:
            continue
        if n.ref not in overlays_by_network:
            n.kind = NETWORK_KIND_SITE
            continue
        reasons = mesh_blockers(n.ref)
        if reasons:
            log.warning(
                "import: network %s stays a site network: %s", n.subnet, "; ".join(reasons)
            )
            n.kind = NETWORK_KIND_SITE
            continue
        n.kind = NETWORK_KIND_MESH
        n.site_ref = None
        n.gateway = n.dhcp_start = n.dhcp_end = None
        n.dhcp_dns = None
        n.vlan = None
        n.wifi_refs = []
        for r in routes_by_network.get(n.ref, []):
            r.network_ref = None
        for o in overlays_by_network[n.ref]:
            _follow_mesh_subnet(o, n)


# The row an import error names (#334): `label` is the English the `detail`
# has always read, `row` its parts — `kind` (this closed set), the row's
# `name` (NULL for an unnamed interface) and its 0-based `index` in the
# document's list, where the row has no name of its own — so the SPA words
# it in the user's language (`common:importRow`).
_ROW_NOUNS = {
    "site": "Site", "wifi": "Wifi", "label": "Label", "cluster": "Cluster",
    "network": "Network", "host": "Host", "overlay": "Overlay",
    "overlay_member": "Overlay member", "appliance": "Appliance",
    "appliance_port": "Appliance port", "bond": "Bond",
    # indexed
    "interface": "Interface", "vip": "VIP", "reservation": "Reservation",
    "site_vpn": "SiteVpn", "link": "Link", "host_link": "Host link",
    "interface_bridge": "Interface bridge", "overlay_route": "Overlay route",
    "uplink": "Uplink", "public_address": "Public address",
    "page": "Page", "in_line_device": "In-line device",
}


def _row(kind: str, name: Optional[str] = None, index: Optional[int] = None) -> dict:
    noun = _ROW_NOUNS[kind]
    if name is not None:
        name = cut(name, NAME_MAX)  # not validated yet: any length
    if index is None:
        label = f"{noun} '{name}'"
    elif kind == "interface":
        label = f"{noun} #{index} ({name or 'unnamed'})"
    else:
        label = f"{noun} #{index}" + (f" ({name})" if name is not None else "")
    return {"label": label, "row": {"kind": kind, "name": name, "index": index}}


# Warnings an import lists: a document can earn one per row.
_WARNINGS_MAX = 500


class _Warnings:
    """The first `_WARNINGS_MAX`, and how many more there were."""

    def __init__(self):
        self._first: list[str] = []
        self._more = 0

    def add(self, text: str) -> None:
        if len(self._first) < _WARNINGS_MAX:
            self._first.append(text)
        else:
            self._more += 1

    def listed(self) -> list[str]:
        return self._first + ([f"… and {self._more} more"] if self._more else [])


def _imported_address(value: str, row: dict, warnings: "_Warnings", *, old: bool = False) -> list[str]:
    """What an address of the document is stored as. Not an address: kept as
    it was typed, as the upgrade to #610 kept it. Only the `old` single fields
    could hold a subnet with an IP in it, and are the two values."""
    values = split_public_address(value)
    if values is None:
        if not value.strip():
            raise api_error("import_row_invalid", **row, message="address: empty")
        warnings.add(f"{row['label']}: public address '{value.strip()}' is not an IP or a subnet, kept as it is")
        return [value.strip()]
    if len(values) > 1 and not old:
        try:
            normalize_public_address(value)
        except ValueError as exc:
            raise api_error("import_row_invalid", **row, message=f"address: {exc}")
    return values


def _insert_public_addresses(
    session: Session, ctx: RequestContext, payload: "ImportPayload", warnings: "_Warnings",
    sites: dict[str, UUID], uplinks: list[UUID], interfaces: dict[str, UUID], vips: dict[str, UUID],
    ports: dict[str, UUID], appliances: dict[str, UUID],
) -> int:
    """The document's public addresses, and the single fields of an older one
    by the rules of the #610 upgrade: a line's on that line, a site's on the
    one line it touches, else at the site. `uplinks` are the ids of
    `payload.uplinks`, everything is flushed."""
    add_row = _batched_add(session)
    count = 0
    owner = owner_fields(ctx)
    # The values on each line and at each site, by its id.
    there: dict[UUID, set[str]] = defaultdict(set)

    def add(address: str, **links) -> None:
        nonlocal count
        add_row(PublicAddress(address=address, tenant_id=ctx.tenant_id, **owner, **links))
        count += 1
        there[links.get("uplink_id") or links["site_id"]].add(address)

    uplink_uuid = {u.ref: uplink_id for u, uplink_id in zip(payload.uplinks, uplinks) if u.ref is not None}
    for idx, a in enumerate(payload.public_addresses):
        add(
            *_imported_address(a.address, _row("public_address", index=idx), warnings),
            description=a.description,
            site_id=sites[a.site_ref] if a.site_ref is not None else None,
            uplink_id=uplink_uuid[a.uplink_ref] if a.uplink_ref is not None else None,
            interface_id=interfaces[a.interface_ref] if a.interface_ref is not None else None,
            vip_id=vips[a.vip_ref] if a.vip_ref is not None else None,
            port_id=ports[a.port_ref] if a.port_ref is not None else None,
            appliance_id=appliances[a.appliance_ref] if a.appliance_ref is not None else None,
        )
    old_lines = [(i, u) for i, u in enumerate(payload.uplinks) if (u.public_address or "").strip()]
    old_sites = [s for s in payload.sites if (s.public_subnet or "").strip()]
    if old_lines or old_sites:
        for idx, u in old_lines:
            for address in _imported_address(u.public_address, _row("uplink", index=idx), warnings, old=True):
                if address not in there[uplinks[idx]]:
                    add(address, uplink_id=uplinks[idx])
        site_lines: dict[Optional[UUID], list[UUID]] = defaultdict(list)
        # The import replaced the scope: its lines are the document's.
        lines = session.exec(scope_list(select(Uplink), Uplink, ctx)).all()
        for uplink_id, line in load_lines(session, lines).items():
            site_lines[line.site_id].append(uplink_id)
        for s in old_sites:
            site_id = sites[s.ref]
            on_lines = [(uplink_id, address) for uplink_id in site_lines[site_id] for address in there[uplink_id]]
            known = {address for _, address in on_lines} | there[site_id]
            values = _imported_address(s.public_subnet, _row("site", s.name), warnings, old=True)
            line = place_of_old_value(values, on_lines)
            for address in values:
                if address not in known:
                    add(address, uplink_id=line, site_id=None if line else site_id)
    return count


def _appliance_networks(payload: "ImportPayload"):
    """(appliance ref, network ref) wherever an appliance has an address."""
    for a in payload.appliances:
        if a.management_ip is not None and a.management_network_ref is not None:
            yield a.ref, a.management_network_ref
        for x in a.addresses:
            yield a.ref, x.network_ref


def _appliance_ips(payload: "ImportPayload"):
    """(appliance name, network ref, IP) of every appliance address that is
    on a network, the management ones included."""
    for a in payload.appliances:
        if a.management_ip is not None and a.management_network_ref is not None:
            yield a.name, a.management_network_ref, a.management_ip
        for x in a.addresses:
            yield a.name, x.network_ref, x.ip


def _insert_pages(session: Session, ctx: RequestContext, pages: List[PageIn], ids: dict, warnings: "_Warnings") -> None:
    """The pages, their links turned into ids: `ids` is, per kind of link, ref
    -> new id. A link to nothing never fails a backup."""
    add_row = _batched_add(session)
    ids = {**ids, "page": {p.ref: uuid4() for p in pages}}
    owner, total = owner_fields(ctx), 0
    for p in pages:
        what = _row("page", p.title)
        body = to_ids(p.body, ids, lambda link: warnings.add(
            f"{what['label']}: link '{cut(link, NAME_MAX)}' does not match any record, kept as a link to a deleted one"
        ))
        try:
            page = PageBase.model_validate({"title": p.title, "body": body})
        except ValidationError as e:
            err = e.errors()[0]
            raise api_error("import_row_invalid", **what, message=f"{err['loc'][0]}: {err['msg']}")
        total += len(page.body)
        if total > PAGES_TOTAL_MAX:
            raise api_error("pages_full", max=PAGES_TOTAL_MAX)
        add_row(Page(
            id=ids["page"][p.ref], tenant_id=ctx.tenant_id, **owner, updated_by_user_id=owner["user_id"],
            title=page.title, body=page.body,
        ))


def _check_vip_routers(payload: "ImportPayload", kinds: dict[str, str], warnings: "_Warnings") -> None:
    """The API's rules for the routers that hold a VIP (#664). What the
    version before could leave while both ran is dropped, never refused."""
    there, names = set(_appliance_networks(payload)), {a.ref: a.name for a in payload.appliances}
    for idx, v in enumerate(payload.vips):
        what = _row("vip", v.hostname, idx)
        for ref in v.appliance_refs or ():
            if ref not in kinds:
                raise api_error("import_appliance_ref_not_found", **what, field="appliance_refs", ref=ref)
            if kinds[ref] != "router":
                raise _refused(what, "vip_router_only", name=names[ref])
        if not v.appliance_refs:
            continue
        kept = [r for r in dict.fromkeys(v.appliance_refs) if (r, v.network_ref) in there]
        if len(kept) < len(set(v.appliance_refs)):
            warnings.add(f"{what['label']}: a router was taken off it — it has no address on the VIP's network")
        if kept and v.cluster_ref is not None:
            warnings.add(f"{what['label']}: its routers were dropped — it is held by a cluster")
            kept = []
        v.appliance_refs = kept


def _refused(row: dict, code: str, **params):
    """A row the API refuses with `code`, in that rule's own words."""
    return api_error("import_row_invalid", **row, message=invalid(code, **params).message())


def _check_paths(payload: "ImportPayload") -> None:
    """The API's rules for what a cable or a line passes through (#749), on
    the cables that are kept."""
    devices = {d.ref: d for d in payload.in_line_devices}
    media = {p.ref: p.media for p in payload.appliance_ports}
    taken: set[tuple[str, int]] = set()
    for kind, rows in (
        ("link", payload.appliance_links), ("host_link", payload.host_links), ("uplink", payload.uplinks),
    ):
        for idx, row in enumerate(rows):
            what, here = _row(kind, index=idx), set()
            if kind == "uplink" and row.path and media.get(row.port_ref) in _m.PORT_CELLULAR_MEDIA:
                raise _refused(what, "path_on_cellular")
            for step in row.path:
                if (device := devices.get(step.device_ref)) is None:
                    raise api_error(
                        "import_in_line_device_ref_not_found", **what, field="device_ref", ref=step.device_ref
                    )
                if step.device_ref in here:
                    raise _refused(what, "path_device_twice", name=device.name)
                here.add(step.device_ref)
                try:
                    check_kind(device.kind, device.name, kind == "uplink")
                    step.position = check_position(device.positions, device.name, step.position)
                except ApiError as exc:
                    raise api_error("import_row_invalid", **what, message=exc.detail) from exc
                if (step.device_ref, step.position) in taken:
                    raise _refused(what, "path_position_taken", name=device.name, position=step.position)
                taken.add((step.device_ref, step.position))


def _check_virtual_appliances(payload: "ImportPayload", warnings: "_Warnings") -> None:
    """The API's rules for a virtual appliance (#584), document-wide: where it
    runs, what only a front panel has, its ports' bridges. As for a VM, a
    placement across clusters and a bridge on no node of it are dropped."""
    hosts = {h.ref: h for h in payload.hosts}
    appliances = {a.ref: a for a in payload.appliances}
    bridges = {i.ref: i for i in payload.interfaces if i.ref is not None}
    for a in payload.appliances:
        what = _row("appliance", a.name)
        a.parent_refs = list(dict.fromkeys(a.parent_refs or ([a.parent_ref] if a.parent_ref else [])))
        try:
            validate_virtual(a.kind, a.virtual, bool(a.parent_refs))
            validate_integrated_ap(a.kind, a.integrated_ap, a.virtual)
            refuse_empty_panel(a.kind, a.panel_layout)
        except ValueError as exc:
            raise api_error("import_row_invalid", **what, message=exc.message()) from exc
        if a.virtual and a.panel_layout is not None:
            raise _refused(what, "appliance_virtual", name=a.name)
        if a.parent_ref is not None and a.parent_ref not in a.parent_refs:
            raise api_error("import_primary_parent_not_eligible", **what)
        for ref in a.parent_refs:
            if ref not in hosts:
                raise api_error("import_host_ref_not_found", **what, field="parent_refs", ref=ref)
            if hosts[ref].kind != "physical":
                raise api_error("import_parent_not_physical", **what)
        if len({hosts[ref].cluster_ref for ref in a.parent_refs}) > 1:
            warnings.add(
                f"Appliance '{a.name}': nodes dropped — they must all belong to the same cluster and these span several"
            )
            a.parent_refs, a.parent_ref = [], None
    for p in payload.appliance_ports:
        appliance = appliances[p.appliance_ref]
        what = _row("appliance_port", p.ref)
        if appliance.virtual and (
            p.speed or p.media or p.poe or p.poe_standard or p.poe_needed or p.untagged_vlan or p.tagged_vlans
        ):
            raise _refused(what, "port_virtual")
        if not appliance.virtual and (p.mac or p.bridge_refs):
            raise _refused(what, "appliance_not_virtual")
        kept = []
        for ref in dict.fromkeys(p.bridge_refs):
            if ref not in bridges:
                raise api_error("import_interface_ref_not_found", **what, field="bridge_refs", ref=ref)
            if bridges[ref].host_ref in appliance.parent_refs:
                kept.append(ref)
            else:
                warnings.add(
                    f"Bridge of a port of '{appliance.name}' dropped — the bridge must be on a node it can run on"
                )
        p.bridge_refs = kept
    virtual_ports = {p.ref for p in payload.appliance_ports if appliances[p.appliance_ref].virtual}
    for idx, lk in enumerate(payload.appliance_links):
        if lk.port_ref in virtual_ports or lk.peer_port_ref in virtual_ports:
            raise _refused(_row("link", index=idx), "port_virtual")
    for b in payload.bonds:
        if b.appliance_ref in appliances and appliances[b.appliance_ref].virtual:
            raise _refused(_row("bond", b.name), "port_virtual")


def _check_cloud(payload: "ImportPayload") -> None:
    """The API's rules for what a provider runs at a cloud site (#717): what
    each kind has, then every site as the document would leave it."""
    appliances = {a.ref: a for a in payload.appliances}
    components: dict[str, dict[str, Component]] = defaultdict(dict)
    for a in payload.appliances:
        what = _row("appliance", a.name)
        try:
            validate_appliance_fields(a.kind, {
                "ranges": a.ranges, "cloud_network_id": a.cloud_network_ref, "managed": a.managed,
                "management_network_id": a.management_network_ref, "addresses": a.addresses,
                "wireless_uplink_id": a.wireless_uplink_ref, "integrated_ap": a.integrated_ap,
                "wifi_ids": a.wifi_refs, "parent_host_ids": a.parent_refs, "parent_host_id": a.parent_ref,
                "panel_layout": a.panel_layout is not None,
            })
        except ValueError as exc:
            raise api_error("import_row_invalid", **what, message=exc.message()) from exc
        if is_cloud_kind(a.kind):
            a.virtual = True
        if a.cloud_network_ref is not None and a.cloud_network_ref not in appliances:
            raise api_error(
                "import_appliance_ref_not_found", **what, field="cloud_network_ref", ref=a.cloud_network_ref
            )
        components[a.site_ref][a.ref] = Component(
            a.ref, a.kind, a.name, a.site_ref, tuple(a.ranges or ()), a.cloud_network_ref
        )
    subnets: dict[str, list[Subnet]] = defaultdict(list)
    for n in payload.networks:
        what = _row("network", n.subnet)
        try:
            validate_way_out(n.way_out_ref, n.no_way_out)
        except ValueError as exc:
            raise api_error("import_row_invalid", **what, message=exc.message()) from exc
        for field, ref in (("cloud_network_ref", n.cloud_network_ref), ("way_out_ref", n.way_out_ref)):
            if ref is not None and ref not in appliances:
                raise api_error("import_appliance_ref_not_found", **what, field=field, ref=ref)
        if n.cloud_network_ref is not None or n.way_out_ref is not None or n.no_way_out:
            if n.site_ref is None:
                raise _refused(what, "mesh_network_fields")
            subnets[n.site_ref].append(Subnet(n.subnet, n.way_out_ref, n.no_way_out, n.cloud_network_ref))
    everything = {ref: c for here in components.values() for ref, c in here.items()}
    for s in payload.sites:
        # Its own, and what they name wherever that is: a document of many
        # sites is read once, not once per site.
        here = components[s.ref]
        named = {ref for x in subnets[s.ref] for ref in (x.way_out, x.cloud_network)}
        named |= {c.cloud_network for c in here.values()}
        named |= {everything[ref].cloud_network for ref in named if ref is not None}
        try:
            check_site(
                s.ref, s.name, s.cloud,
                here | {ref: everything[ref] for ref in named if ref is not None}, subnets[s.ref],
            )
        except ApiError as exc:
            raise api_error("import_row_invalid", **_row("site", s.name), message=exc.detail) from exc
    for p in payload.appliance_ports:
        if is_cloud_kind(appliances[p.appliance_ref].kind):
            raise api_error(
                "import_row_invalid", **_row("appliance_port", p.ref),
                message=api_error("appliance_cloud_port", name=appliances[p.appliance_ref].name).detail,
            )
    for b in payload.bonds:
        if b.appliance_ref in appliances and is_cloud_kind(appliances[b.appliance_ref].kind):
            raise api_error(
                "import_row_invalid", **_row("bond", b.name),
                message=api_error("appliance_cloud_port", name=appliances[b.appliance_ref].name).detail,
            )


def _check_mesh_networks(payload: "ImportPayload") -> None:
    """The API's rules for a network's kind, document-wide (#343): M1 (a mesh
    network has no site, gateway, DHCP, VLAN or Wi-Fi; a site network has a
    site), a mesh network is owned by exactly one overlay, and no VIP,
    appliance's address or reservation sits on one. An overlay's subnet
    follows its mesh network's."""
    refuse = _refused
    mesh_refs = set()
    overlays_by_network: dict[str, list] = {}
    for o in payload.overlays:
        overlays_by_network.setdefault(o.network_ref, []).append(o)
    for n in payload.networks:
        row = _row("network", n.subnet)
        if n.kind == NETWORK_KIND_MESH:
            if n.wifi_refs or n.scan_ignores or n.scan_ignores_pool or any(
                v is not None
                for v in (n.site_ref, n.gateway, n.dhcp_start, n.dhcp_end, n.dhcp_dns, n.vlan)
            ):
                raise refuse(row, "mesh_network_fields")
            owners = overlays_by_network.get(n.ref, [])
            if not owners:
                raise refuse(row, "mesh_network_via_overlay")
            if len(owners) > 1:
                raise refuse(_row("overlay", owners[1].name), "overlay_network_not_mesh")
            _follow_mesh_subnet(owners[0], n)
            mesh_refs.add(n.ref)
        elif n.site_ref is None:
            raise refuse(row, "site_network_needs_site")
    for idx, v in enumerate(payload.vips):
        if v.network_ref in mesh_refs:
            raise refuse(_row("vip", v.hostname, idx), "not_on_mesh_network")
    for idx, r in enumerate(payload.ip_reservations):
        if r.network_ref in mesh_refs:
            raise refuse(_row("reservation", r.ip, idx), "not_on_mesh_network")
    for a in payload.appliances:
        if a.management_network_ref in mesh_refs or any(x.network_ref in mesh_refs for x in a.addresses):
            raise refuse(_row("appliance", a.name), "not_on_mesh_network")


# Rows written per INSERT batch by the import: enough to make the round trips
# negligible, few enough that a batch's objects are freed before the next.
_IMPORT_BATCH = 1000


def _batched_add(session: Session):
    """`session.add` that flushes every `_IMPORT_BATCH` rows. The caller
    flushes once more after the last one, before anything refers to it."""
    pending = 0

    def add(row) -> None:
        nonlocal pending
        session.add(row)
        pending += 1
        if pending >= _IMPORT_BATCH:
            session.flush()
            pending = 0

    return add


def _update_by_id(session: Session, model, rows: list[dict]) -> None:
    """UPDATE the rows named by their `id`, each with its own values (every
    dict with the same keys), without loading them."""
    if rows:
        session.flush()
        session.exec(update(model), params=rows)


@router.post(
    "/api/import",
    responses={
        408: {"description": "The document took too long to arrive (`import_upload_timeout`)."},
        413: {"description": "The document is too large, holds more than `MAX_IMPORT_ROWS` rows (`import_too_many_rows`), or more keys, values and lists than that many rows can (`import_too_many_values`)."},
        415: {"description": "The document was not sent as JSON (`import_not_json`): the `Content-Type` must be `application/json`."},
        429: {"description": "Another import is running, or one of this user's is still arriving (`import_busy`), or this user ran too many (`rate_limited`)."},
    },
)
def import_all(
    payload: ImportPayload,
    request: Request,
    replace: bool = Query(
        True,
        description=(
            "If true (default), wipe ALL the user's existing data before "
            "importing. If false, the endpoint refuses to run when the user "
            "already has any data."
        ),
    ),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Import a document previously produced by `GET /api/export`.

    Created records land in the caller's CURRENT scope: `user_id` is the
    caller and `tenant_id` is the active tenant (NULL in personal scope).
    Any `id`, `user_id`, `tenant_id`, `created_at`, `updated_at` field
    present in the payload is silently ignored (Pydantic `extra="ignore"`).

    Validation runs in 3 stages, all under one transaction:

      1. Schema-level checks: `$schema` matches, all `_ref` values are
         unique within their resource type, every cross-ref resolves.
      2. Cross-field validation: network coherence (subnet / gateway / DHCP
         range).
      3. Insert in dependency order; FK + unique constraints catch the rest.

    Any failure → rollback, no partial state. A backup may hold a few things
    the API has since learnt to refuse (a bridge on a node the VM left, an
    address outside its subnet): they never fail it — each is dropped or
    kept, and listed in `warnings`."""
    # Tenant scope: full restore is an admin-only operation (also blocks
    # service-account manager/viewer tokens, which never hold ROLE_ADMIN).
    # Personal scope (tenant_id None) stays open to the owning user.
    if ctx.tenant_id is not None and ctx.role != ROLE_ADMIN:
        raise api_error("transfer_admin_only")
    require_write(ctx)

    if payload.schema_id != SCHEMA_ID:
        raise api_error("import_schema_unsupported", schema=payload.schema_id, expected=SCHEMA_ID)

    owner = owner_fields(ctx)
    tenant_id = ctx.tenant_id

    # --------------------------------------------------------------
    # 0. CRUD-grade field validation
    #
    # The table SQLModels do NOT run field validators on construction, so
    # everything inserted below would otherwise bypass the normalizers the
    # CRUD endpoints enforce (enum values, IP/MAC formats, lat/long
    # ranges, string lengths). Run every imported item through the same
    # *Base schema its CRUD path uses and write the normalized values
    # back, so inserts and the document-level duplicate checks operate on
    # canonical forms. A document that fails here would also have been
    # rejected by the equivalent POST/PUT.
    # --------------------------------------------------------------
    def _crud_validate(schema_cls, item, fields: dict, row: dict):
        try:
            validated = schema_cls.model_validate(fields)
        except ValidationError as e:
            err = e.errors()[0]
            loc = ".".join(str(x) for x in err["loc"])
            msg = f"{loc}: {err['msg']}" if loc else err["msg"]
            raise api_error("import_row_invalid", **row, message=msg)
        for name in fields:
            setattr(item, name, getattr(validated, name))

    for s in payload.sites:
        _crud_validate(
            SiteCreate, s,
            {
                "name": s.name, "description": s.description,
                "latitude": s.latitude, "longitude": s.longitude,
                "image_base64": s.image_base64,
                "icon_emoji": s.icon_emoji,
                "download_mbps": s.download_mbps,
                "upload_mbps": s.upload_mbps,
                "speedtest_expected": s.speedtest_expected,
                "cloud": s.cloud,
                "region": s.region, "zone": s.zone,
                "color": s.color,
            },
            _row("site", s.name),
        )
    for d in payload.in_line_devices:
        fields = d.model_dump(exclude={"ref", "site_ref"})
        _crud_validate(_m.InLineFields, d, fields, _row("in_line_device", d.name))
    for w in payload.wifis:
        _crud_validate(
            WifiBase, w,
            {
                "ssid": w.ssid, "description": w.description,
                "password": w.password, "band": w.band,
                "security": w.security,
            },
            _row("wifi", w.ssid),
        )
        # All or nothing (#351): with a vault every password is an
        # envelope, without one none is.
        if w.password and payload.wifi_vault and not is_wifi_secret(w.password):
            raise api_error("import_wifi_password_not_encrypted", **_row("wifi", w.ssid))
        if w.password and not payload.wifi_vault and is_wifi_secret(w.password):
            raise api_error("import_wifi_password_needs_vault", **_row("wifi", w.ssid))
    for l in payload.labels:
        _crud_validate(
            LabelBase, l,
            {"name": l.name, "description": l.description},
            _row("label", l.name),
        )
    for c in payload.clusters:
        _crud_validate(
            ClusterBase, c,
            {"name": c.name, "description": c.description},
            _row("cluster", c.name),
        )
    for n in payload.networks:
        _crud_validate(
            NetworkBase, n,
            {
                "subnet": n.subnet, "description": n.description,
                "gateway": n.gateway, "dhcp_start": n.dhcp_start,
                "dhcp_end": n.dhcp_end, "dhcp_dns": n.dhcp_dns,
                "vlan": n.vlan, "external_source": n.external_source,
                "external_id": n.external_id,
                **({"kind": n.kind} if n.kind is not None else {}),
            },
            _row("network", n.subnet),
        )
        ignored: set[str] = set()
        for i in n.scan_ignores:
            _crud_validate(ScanIgnoreCreate, i, {"mac": i.mac, "ip": i.ip, "note": i.note}, _row("network", n.subnet))
            if (device := i.mac or i.ip) in ignored:
                raise _refused(_row("network", n.subnet), "scan_already_ignored", device=device)
            ignored.add(device)
    for h in payload.hosts:
        _crud_validate(
            HostBase, h,
            {
                "hostname": h.hostname, "description": h.description,
                "kind": h.kind, "role": h.role,
                "external_source": h.external_source,
                "external_id": h.external_id,
            },
            _row("host", h.hostname),
        )
    for idx, iface in enumerate(payload.interfaces):
        _crud_validate(
            InterfaceBase, iface,
            {
                "name": iface.name, "ip": iface.ip,
                "mac": iface.mac, "tagged": iface.tagged,
                "poe_needed": iface.poe_needed, "media": iface.media, "speed": iface.speed,
                **(
                    {"addressing": iface.addressing}
                    if iface.addressing is not None
                    else {}
                ),
            },
            _row("interface", iface.name, idx),
        )
    for idx, v in enumerate(payload.vips):
        _crud_validate(
            VipBase, v,
            {
                "hostname": v.hostname, "description": v.description,
                "ip": v.ip, "mac": v.mac,
                "external_source": v.external_source,
                "external_id": v.external_id,
            },
            _row("vip", v.hostname, idx),
        )
    for idx, r in enumerate(payload.ip_reservations):
        _crud_validate(
            IpReservationBase, r,
            {"ip": r.ip, "note": r.note},
            _row("reservation", r.ip, idx),
        )
    for idx, t in enumerate(payload.site_vpns):
        _crud_validate(
            SiteVpnBase, t,
            {"ip_a": t.ip_a, "ip_b": t.ip_b},
            _row("site_vpn", index=idx),
        )
    for o in payload.overlays:
        _crud_validate(
            OverlayBase, o,
            {
                "name": o.name, "provider": o.provider,
                "topology": o.topology, "description": o.description,
                "subnet": o.subnet,
            },
            _row("overlay", o.name),
        )
    for m in payload.overlay_members:
        _crud_validate(
            OverlayMemberBase, m,
            {
                "name": m.name, "kind": m.kind,
                "overlay_ip": m.overlay_ip, "is_router": m.is_router,
                "connected": m.connected, "client_version": m.client_version,
            },
            _row("overlay_member", m.name),
        )
    for idx, r in enumerate(payload.overlay_routes):
        _crud_validate(
            OverlayRouteBase, r,
            {
                "subnet": r.subnet, "name": r.name, "metric": r.metric,
                "masquerade": r.masquerade, "enabled": r.enabled,
            },
            _row("overlay_route", r.subnet, idx),
        )
    for a in payload.appliances:
        _crud_validate(
            NetworkApplianceBase, a,
            {
                "kind": a.kind, "name": a.name, "model": a.model,
                "description": a.description,
                "management_ip": a.management_ip,
                "management_mac": a.management_mac,
                "managed": a.managed,
                "poe_needed": a.poe_needed,
                "ranges": a.ranges,
                "external_source": a.external_source,
                "external_id": a.external_id,
            },
            _row("appliance", a.name),
        )
        for x in a.addresses:
            _crud_validate(_m.ApplianceAddressBase, x, {"ip": x.ip}, _row("appliance", a.name))
        # The unmanaged rule (#529) on the network the row names, which the
        # model above only knows as a ref.
        if not a.managed and a.management_network_ref:
            raise api_error(
                "import_row_invalid",
                **_row("appliance", a.name),
                message="An unmanaged appliance has no management network",
            )
        if not a.managed and a.addresses:
            raise api_error(
                "import_row_invalid",
                **_row("appliance", a.name),
                message=invalid("appliance_unmanaged_addresses").message(),
            )
    for p in payload.appliance_ports:
        _crud_validate(
            AppliancePortBase, p,
            {
                "number": p.number, "label": p.label, "speed": p.speed,
                "media": p.media, "poe": p.poe, "poe_standard": p.poe_standard,
                "poe_needed": p.poe_needed, "role": p.role, "mac": p.mac,
                "untagged_vlan": p.untagged_vlan, "tagged_vlans": p.tagged_vlans,
            },
            _row("appliance_port", p.ref),
        )
        if p.poe_standard is not None and not p.poe:
            raise api_error(
                "import_row_invalid",
                **_row("appliance_port", p.ref),
                message="A port with a PoE standard supplies PoE",
            )
        if p.poe_needed is not None and p.poe:
            raise api_error(
                "import_row_invalid",
                **_row("appliance_port", p.ref),
                message="A port supplies PoE or takes it, never both",
            )
    for bd in payload.bonds:
        # Bond has no non-table base schema (BondCreate wants member
        # UUIDs we don't have yet), so mirror its two field rules here.
        if bd.mode not in ALLOWED_BOND_MODES:
            raise api_error("import_bond_mode_invalid", name=bd.name, modes=sorted(ALLOWED_BOND_MODES))
        if not bd.name or len(bd.name) > NAME_MAX:
            raise api_error("import_bond_name_length", name=bd.name[:80], max_length=NAME_MAX)

    # Every network gets its kind (#343): an older document's overlay range
    # becomes a mesh network when it is clean, as the migration did.
    _resolve_network_kinds(payload)
    _check_mesh_networks(payload)
    # A subnet once in each place (#466, #724), the rule of
    # `routers/_subnet_place.py`. The import replaces the scope, so the
    # document is the whole of it.
    seen_subnets: set[tuple] = set()
    for n in payload.networks:
        if n.kind != NETWORK_KIND_SITE:
            continue
        place = (n.subnet, n.site_ref, n.cloud_network_ref)
        if place in seen_subnets:
            raise api_error("import_duplicate_subnet", **_row("network", n.subnet), subnet=n.subnet)
        seen_subnets.add(place)

    # --------------------------------------------------------------
    # 1. Cross-ref validation (pure in-memory, no DB calls yet)
    # --------------------------------------------------------------

    def _check_unique(refs: list[str], kind: str) -> None:
        seen: set[str] = set()
        for r in refs:
            if r in seen:
                raise api_error("import_ref_duplicate", kind=kind, ref=r)
            seen.add(r)

    _check_unique([s.ref for s in payload.sites], "site")
    _check_unique([w.ref for w in payload.wifis], "wifi")
    _check_unique([l.ref for l in payload.labels], "label")
    _check_unique([c.ref for c in payload.clusters], "cluster")
    _check_unique([n.ref for n in payload.networks], "network")
    _check_unique([h.ref for h in payload.hosts], "host")

    site_refs = {s.ref for s in payload.sites}
    wifi_refs = {w.ref for w in payload.wifis}
    label_refs = {l.ref for l in payload.labels}
    cluster_refs = {c.ref for c in payload.clusters}
    network_refs = {n.ref for n in payload.networks}
    host_refs = {h.ref for h in payload.hosts}

    _check_unique([p.ref for p in payload.pages], "page")
    _check_unique([d.ref for d in payload.in_line_devices], "in-line device")
    for d in payload.in_line_devices:
        if d.site_ref not in site_refs:
            raise api_error(
                "import_site_ref_not_found", **_row("in_line_device", d.name), field="site_ref", ref=d.site_ref
            )
    _check_unique([o.ref for o in payload.overlays], "overlay")
    _check_unique([m.ref for m in payload.overlay_members], "overlay member")
    overlay_refs = {o.ref for o in payload.overlays}
    member_overlay_ref = {m.ref: m.overlay_ref for m in payload.overlay_members}
    overlay_member_refs = set(member_overlay_ref)

    for o in payload.overlays:
        if o.network_ref is not None and o.network_ref not in network_refs:
            raise api_error(
                "import_network_ref_not_found",
                **_row("overlay", o.name),
                field="network_ref",
                ref=o.network_ref,
            )
    member_appliance_refs = {a.ref for a in payload.appliances}
    for m in payload.overlay_members:
        if m.overlay_ref not in overlay_refs:
            raise api_error(
                "import_overlay_ref_not_found",
                **_row("overlay_member", m.name),
                field="overlay_ref",
                ref=m.overlay_ref,
            )
        if m.host_ref is not None and m.host_ref not in host_refs:
            raise api_error(
                "import_host_ref_not_found",
                **_row("overlay_member", m.name),
                field="host_ref",
                ref=m.host_ref,
            )
        if m.appliance_ref is not None:
            if m.host_ref is not None:
                raise api_error("member_host_and_appliance")
            if m.appliance_ref not in member_appliance_refs:
                raise api_error(
                    "import_appliance_ref_not_found",
                    **_row("overlay_member", m.name),
                    field="appliance_ref",
                    ref=m.appliance_ref,
                )
    for idx, r in enumerate(payload.overlay_routes):
        row = _row("overlay_route", r.subnet, idx)
        if r.overlay_ref not in overlay_refs:
            raise api_error("import_overlay_ref_not_found", **row, field="overlay_ref", ref=r.overlay_ref)
        if r.site_ref not in site_refs:
            raise api_error("import_site_ref_not_found", **row, field="site_ref", ref=r.site_ref)
        if r.network_ref is not None and r.network_ref not in network_refs:
            raise api_error("import_network_ref_not_found", **row, field="network_ref", ref=r.network_ref)
        if r.router_member_ref not in overlay_member_refs:
            raise api_error(
                "import_overlay_member_ref_not_found",
                **row,
                field="router_member_ref",
                ref=r.router_member_ref,
            )
        if member_overlay_ref[r.router_member_ref] != r.overlay_ref:
            raise api_error(
                "import_route_member_other_overlay", **row, ref=r.router_member_ref
            )

    for n in payload.networks:
        if n.site_ref is not None and n.site_ref not in site_refs:
            raise api_error(
                "import_site_ref_not_found",
                **_row("network", n.subnet),
                field="site_ref",
                ref=n.site_ref,
            )
        for ref in n.wifi_refs:
            if ref not in wifi_refs:
                raise api_error(
                    "import_wifi_ref_not_found",
                    **_row("network", n.subnet),
                    field="wifi_refs",
                    ref=ref,
                )

    # Build ref -> kind / cluster maps so we can validate the eligible-parent
    # set invariants (parents must be physical and share the VM's cluster; a
    # host with parents must be virtual) without a second iteration.
    host_kind_by_ref = {h.ref: h.kind for h in payload.hosts}
    host_cluster_by_ref = {h.ref: h.cluster_ref for h in payload.hosts}
    # Non-fatal findings, returned to the caller as `warnings`: what the API
    # refuses but an earlier version could leave in a workspace, and so in
    # its backups (#133, #538) — a placement across clusters or on a host
    # that is no VM, a bridge on a node the VM left, a VM on a Wi-Fi, a
    # second cable, an address outside its subnet. Refusing the whole backup
    # for one would make a restore impossible: a link that means nothing any
    # more is dropped, an address (the user's data) is kept, and it is said.
    #
    # A VM with parent nodes and NO cluster of its own is NOT a finding any
    # more: placement is independent of the VM's cluster, so that document is
    # simply valid and round-trips untouched.
    warnings = _Warnings()
    dropped_parent_refs: dict[str, set[str]] = {}

    for h in payload.hosts:
        for lref in h.label_refs:
            if lref not in label_refs:
                raise api_error("import_label_ref_not_found", **_row("host", h.hostname), field="label_ref", ref=lref)
        if h.cluster_ref is not None and h.cluster_ref not in cluster_refs:
            raise api_error(
                "import_cluster_ref_not_found",
                **_row("host", h.hostname),
                field="cluster_ref",
                ref=h.cluster_ref,
            )
        # Effective eligible set: the explicit list wins, else the lone primary
        # (legacy single-parent doc). The primary must be a member when both
        # are present.
        eff_parent_refs = h.parent_host_refs or (
            [h.parent_host_ref] if h.parent_host_ref else []
        )
        if eff_parent_refs and h.kind != "virtual":
            warnings.add(f"Host '{h.hostname}': parent nodes dropped — only a VM runs on other hosts")
            h.parent_host_refs, h.parent_host_ref = [], None
        elif eff_parent_refs:
            if (
                h.parent_host_ref is not None
                and h.parent_host_ref not in eff_parent_refs
            ):
                raise api_error("import_primary_parent_not_eligible", **_row("host", h.hostname))
            for pref in eff_parent_refs:
                if pref == h.ref:
                    raise api_error("import_parent_is_self", **_row("host", h.hostname))
                if pref not in host_kind_by_ref:
                    raise api_error(
                        "import_host_ref_not_found",
                        **_row("host", h.hostname),
                        field="parent_host_ref",
                        ref=pref,
                    )
                if host_kind_by_ref[pref] != "physical":
                    raise api_error("import_parent_not_physical", **_row("host", h.hostname))
            # Set-level rule: every eligible node in ONE cluster. The VM's own
            # cluster is irrelevant. When the set disagrees we cannot tell
            # which half was meant, so the whole placement goes.
            kept = [p for p in eff_parent_refs if p not in dropped_parent_refs.get(h.ref, set())]
            if len({host_cluster_by_ref.get(p) for p in kept}) > 1:
                warnings.add(
                    f"Host '{h.hostname}': parent nodes dropped — placement "
                    "nodes must all belong to the same cluster and these span "
                    "several"
                )
                dropped_parent_refs.setdefault(h.ref, set()).update(kept)

    subnet_by_network_ref = {n.ref: n.subnet for n in payload.networks}

    def _warn_if_outside(row: dict, ip: str, network_ref: str) -> None:
        subnet = subnet_by_network_ref[network_ref]
        if ip_address(ip) not in ip_network(subnet, strict=False):
            warnings.add(f"{row['label']}: {ip} is outside its network {subnet} — restored as it was")

    iface_by_ref = {
        iface.ref: iface for iface in payload.interfaces if iface.ref is not None
    }
    for idx, iface in enumerate(payload.interfaces):
        if iface.host_ref not in host_refs:
            raise api_error(
                "import_host_ref_not_found",
                **_row("interface", iface.name, idx),
                field="host_ref",
                ref=iface.host_ref,
            )
        if iface.network_ref is None:
            # No network ⇒ no IP (nothing to validate/de-duplicate against).
            if iface.ip is not None:
                raise api_error("import_ip_requires_network", **_row("interface", iface.name, idx))
        elif iface.network_ref not in network_refs:
            raise api_error(
                "import_network_ref_not_found",
                **_row("interface", iface.name, idx),
                field="network_ref",
                ref=iface.network_ref,
            )
        # Same addressing invariants the API enforces, so a document cannot
        # describe a row the API itself would refuse to create.
        if iface.addressing == "dhcp":
            if iface.network_ref is None:
                raise api_error("import_dhcp_requires_network", **_row("interface", iface.name, idx))
            if iface.ip is not None:
                raise api_error("import_dhcp_with_ip", **_row("interface", iface.name, idx))
        elif iface.addressing == "reserved":
            if iface.network_ref is None:
                raise api_error("import_reserved_requires_network", **_row("interface", iface.name, idx))
            if iface.ip is None:
                raise api_error("import_reserved_requires_ip", **_row("interface", iface.name, idx))
        elif iface.addressing == "none" and iface.ip is not None:
            raise api_error("import_no_addressing_with_ip", **_row("interface", iface.name, idx))
        # Intra-host bridge pointer: target must be a referenced interface on
        # the SAME host, and the document's chain must not loop.
        if iface.bridged_to_ref is not None:
            target = iface_by_ref.get(iface.bridged_to_ref)
            if target is None:
                raise api_error(
                    "import_interface_ref_not_found",
                    **_row("interface", iface.name, idx),
                    field="bridged_to_ref",
                    ref=iface.bridged_to_ref,
                )
            if iface.ref is not None and iface.bridged_to_ref == iface.ref:
                raise api_error("import_bridged_to_self", **_row("interface", iface.name, idx))
            if target.host_ref != iface.host_ref:
                raise api_error("import_bridged_to_other_host", **_row("interface", iface.name, idx))
            # Walk the document chain to reject cycles (A → B → A).
            visited = {iface.ref} if iface.ref is not None else set()
            cursor = target
            for _ in range(32):
                if cursor.ref is not None:
                    if cursor.ref in visited:
                        raise api_error(
                            "import_bridge_chain_cycle",
                            **_row("interface", iface.name, idx),
                        )
                    visited.add(cursor.ref)
                if cursor.bridged_to_ref is None:
                    break
                nxt = iface_by_ref.get(cursor.bridged_to_ref)
                if nxt is None:
                    break  # dangling ref → reported on its own row
                cursor = nxt
            else:
                raise api_error("import_bridge_chain_too_long", **_row("interface", iface.name, idx))

    for idx, v in enumerate(payload.vips):
        if v.network_ref not in network_refs:
            raise api_error(
                "import_network_ref_not_found",
                **_row("vip", v.hostname, idx),
                field="network_ref",
                ref=v.network_ref,
            )
        if v.cluster_ref is not None and v.cluster_ref not in cluster_refs:
            raise api_error(
                "import_cluster_ref_not_found",
                **_row("vip", v.hostname, idx),
                field="cluster_ref",
                ref=v.cluster_ref,
            )

    for idx, r in enumerate(payload.ip_reservations):
        if r.network_ref not in network_refs:
            raise api_error(
                "import_network_ref_not_found",
                **_row("reservation", r.ip, idx),
                field="network_ref",
                ref=r.network_ref,
            )
        _warn_if_outside(_row("reservation", index=idx), r.ip, r.network_ref)

    for idx, t in enumerate(payload.site_vpns):
        if t.site_a_ref not in site_refs:
            raise api_error("import_site_ref_not_found", **_row("site_vpn", index=idx), field="site_a_ref", ref=t.site_a_ref)
        if t.site_b_ref not in site_refs:
            raise api_error("import_site_ref_not_found", **_row("site_vpn", index=idx), field="site_b_ref", ref=t.site_b_ref)
        if t.site_a_ref == t.site_b_ref:
            raise api_error("import_vpn_same_site", **_row("site_vpn", index=idx))

    # ---- Appliances / ports / links cross-refs ----
    _check_unique([a.ref for a in payload.appliances], "appliance")
    _check_unique([p.ref for p in payload.appliance_ports], "appliance port")
    # Interface refs are optional; only the present ones must be unique and
    # are eligible as link targets.
    interface_refs = [
        iface.ref for iface in payload.interfaces if iface.ref is not None
    ]
    _check_unique(interface_refs, "interface")
    interface_ref_set = set(interface_refs)

    appliance_refs = {a.ref for a in payload.appliances}
    port_refs = {p.ref for p in payload.appliance_ports}
    appliance_of_port = {p.ref: p.appliance_ref for p in payload.appliance_ports}

    for a in payload.appliances:
        if a.site_ref not in site_refs:
            raise api_error(
                "import_site_ref_not_found",
                **_row("appliance", a.name),
                field="site_ref",
                ref=a.site_ref,
            )
        if (
            a.management_network_ref is not None
            and a.management_network_ref not in network_refs
        ):
            raise api_error(
                "import_network_ref_not_found",
                **_row("appliance", a.name),
                field="management_network_ref",
                ref=a.management_network_ref,
            )
        for x in a.addresses:
            if x.network_ref not in network_refs:
                raise api_error(
                    "import_network_ref_not_found", **_row("appliance", a.name), field="network_ref", ref=x.network_ref
                )
            # Its own port only, like the API.
            if x.port_ref is not None and appliance_of_port.get(x.port_ref) != a.ref:
                raise api_error(
                    "import_port_ref_not_found", **_row("appliance", a.name), field="port_ref", ref=x.port_ref
                )
        for wref in a.wifi_refs:
            if wref not in wifi_refs:
                raise api_error("import_wifi_ref_not_found", **_row("appliance", a.name), field="wifi_ref", ref=wref)
        if a.wifi_refs and not broadcasts(a):
            raise api_error("import_wifi_on_non_ap", **_row("appliance", a.name))

    appliance_kind_by_ref = {a.ref: a.kind for a in payload.appliances}
    appliance_by_ref = {a.ref: a for a in payload.appliances}
    # Wireless uplinks (#580), as the API: only an access point has one, to
    # what broadcasts, never a loop (nor a cable too, below with the cables).
    air_uplink = {a.ref: a.wireless_uplink_ref for a in payload.appliances}
    # A chain already walked to its end is not walked again: the work is the
    # number of access points, not its square.
    air_checked: set[str] = set()
    for a in payload.appliances:
        if a.wireless_uplink_ref is None:
            continue
        what = _row("appliance", a.name)
        if a.wireless_uplink_ref not in appliance_refs:
            raise api_error(
                "import_appliance_ref_not_found", **what, field="wireless_uplink_ref", ref=a.wireless_uplink_ref
            )
        if a.kind != "ap" or not broadcasts(appliance_by_ref[a.wireless_uplink_ref]):
            raise _refused(what, "wireless_uplink_ap_only")
        walked: set[str] = set()
        ref: Optional[str] = a.ref
        while ref is not None and ref not in air_checked:
            if ref in walked:
                raise api_error("import_row_invalid", **what, message="Its wireless uplink loops back to it")
            walked.add(ref)
            ref = air_uplink.get(ref)
        air_checked |= walked
    printed_seen: set[tuple[str, str, int]] = set()
    for p in payload.appliance_ports:
        # Unique per appliance, as the API (#519), on the resolved value.
        printed = p.printed_or_number(appliance_kind_by_ref.get(p.appliance_ref))
        if printed is None:
            if p.number_prefix:
                raise _refused(_row("appliance_port", p.ref), "port_prefix_without_number")
        else:
            if (p.appliance_ref, p.number_prefix, printed) in printed_seen:
                raise api_error(
                    "import_port_printed_number_duplicate",
                    **_row("appliance_port", p.ref),
                    printed_number=printed_name(p.number_prefix, printed),
                )
            printed_seen.add((p.appliance_ref, p.number_prefix, printed))
        if p.appliance_ref not in appliance_refs:
            raise api_error(
                "import_appliance_ref_not_found",
                **_row("appliance_port", p.ref),
                field="appliance_ref",
                ref=p.appliance_ref,
            )
        # `role` is unvalidated on the wire — reject unknown values here.
        if p.role not in ALLOWED_PORT_ROLES:
            raise api_error(
                "import_port_role_invalid",
                **_row("appliance_port", p.ref),
                role=p.role,
            )
        # Mirror the API rule: WAN ports only on routers.
        if (
            p.role == "wan"
            and appliance_kind_by_ref.get(p.appliance_ref) != "router"
        ):
            raise api_error("import_wan_on_non_router", **_row("appliance_port", p.ref))
        # An access point's need is on its appliance row (#634).
        if p.poe_needed is not None and appliance_kind_by_ref.get(p.appliance_ref) == "ap":
            raise api_error(
                "import_row_invalid",
                **_row("appliance_port", p.ref),
                message="An access point records the PoE it needs on itself, not on a port",
            )
    _check_cloud(payload)
    _check_virtual_appliances(payload, warnings)

    # Uplinks: one per WAN port (#361) or host's interface (#597), as the API.
    port_role_by_ref = {p.ref: p.role for p in payload.appliance_ports}
    mesh_refs = {n.ref for n in payload.networks if n.kind == NETWORK_KIND_MESH}
    bond_member_refs = {m for b in payload.bonds for m in b.member_refs}
    uplinked: set[str] = set()
    uplinked_ifaces: set[str] = set()
    for idx, u in enumerate(payload.uplinks):
        if (u.port_ref is None) == (u.interface_ref is None):
            raise api_error("import_uplink_place_ambiguous", **_row("uplink", index=idx))
        if u.interface_ref is not None:
            what = _row("uplink", index=idx)
            iface = iface_by_ref.get(u.interface_ref)
            if iface is None:
                raise api_error("import_interface_ref_not_found", **what, field="interface_ref", ref=u.interface_ref)
            if iface.network_ref in mesh_refs:
                raise _refused(what, "uplink_on_mesh_interface")
            if u.interface_ref in bond_member_refs:
                raise api_error("import_uplink_on_bond_member", **what, ref=u.interface_ref)
            if u.interface_ref in uplinked_ifaces:
                raise api_error("import_uplink_interface_twice", **what, ref=u.interface_ref)
            uplinked_ifaces.add(u.interface_ref)
            continue
        if u.port_ref not in port_refs:
            raise api_error("import_port_ref_not_found", **_row("uplink", index=idx), field="port_ref", ref=u.port_ref)
        if port_role_by_ref.get(u.port_ref) != "wan":
            raise api_error("import_uplink_port_not_wan", **_row("uplink", index=idx), ref=u.port_ref)
        if u.port_ref in uplinked:
            raise api_error("import_uplink_port_twice", **_row("uplink", index=idx), ref=u.port_ref)
        uplinked.add(u.port_ref)

    # Public addresses (#610). One recorded twice at a site, one another row
    # has as its IP, or one on a bond's member are taken as they are: an edit
    # of something else (a router moved, an interface bonded) leaves them.
    _check_unique([u.ref for u in payload.uplinks if u.ref is not None], "uplink")
    _check_unique([v.ref for v in payload.vips if v.ref is not None], "vip")
    address_links = {
        "site_ref": ("import_site_ref_not_found", {s.ref for s in payload.sites}),
        "uplink_ref": ("import_uplink_ref_not_found", {u.ref for u in payload.uplinks}),
        "interface_ref": ("import_interface_ref_not_found", iface_by_ref),
        "vip_ref": ("import_vip_ref_not_found", {v.ref for v in payload.vips}),
        "port_ref": ("import_port_ref_not_found", port_refs),
        "appliance_ref": ("import_appliance_ref_not_found", appliance_refs),
    }
    for idx, a in enumerate(payload.public_addresses):
        what = _row("public_address", index=idx)
        try:
            validate_public_address_links(a.site_ref, a.uplink_ref, a.interface_ref, a.vip_ref, a.port_ref, a.appliance_ref)
        except ValueError as exc:
            raise api_error("import_row_invalid", **what, message=str(exc))
        for field, (code, known) in address_links.items():
            ref = getattr(a, field)
            if ref is not None and ref not in known:
                raise api_error(code, **what, field=field, ref=ref)
        if a.appliance_ref is not None and appliance_kind_by_ref[a.appliance_ref] not in _m.CLOUD_ADDRESS_KINDS:
            raise _refused(
                what, "appliance_cloud_field", field="public_addresses", kind=appliance_kind_by_ref[a.appliance_ref]
            )

    _check_vip_routers(payload, appliance_kind_by_ref, warnings)

    hostname_by_ref = {h.ref: h.hostname for h in payload.hosts}

    def _iface_name(ref: str) -> str:
        i = iface_by_ref[ref]
        return f"{hostname_by_ref[i.host_ref]} {i.name or '(unnamed interface)'}"

    # The intrinsic uplinks that are over the air (#580): they take no cable.
    air_ports = {
        p.ref for p in payload.appliance_ports
        if p.number == AP_UPLINK_PORT_NUMBER and air_uplink.get(p.appliance_ref) is not None
    }
    import_ports = {p.ref: p for p in payload.appliance_ports}

    def _port_of(ref: str) -> str:
        p = import_ports[ref]
        a = appliance_by_ref[p.appliance_ref]
        return f"{a.name} {port_name(p, a.kind, None)}"

    # One cable per end. Two requests at once could leave a second one before
    # the ends were held (#726): the first is kept.
    cabled_ends: set[tuple[str, str]] = set()
    kept_links = []
    for idx, lk in enumerate(payload.appliance_links):
        if lk.port_ref in air_ports or lk.peer_port_ref in air_ports:
            raise api_error(
                "import_row_invalid", **_row("link", index=idx),
                message="It is on the uplink of an access point whose uplink is wireless",
            )
        if lk.port_ref not in port_refs:
            raise api_error("import_port_ref_not_found", **_row("link", index=idx), field="port_ref", ref=lk.port_ref)
        has_port = lk.peer_port_ref is not None
        has_iface = lk.peer_interface_ref is not None
        if has_port == has_iface:
            raise api_error("import_link_peer_ambiguous", **_row("link", index=idx))
        if has_port:
            if lk.peer_port_ref not in port_refs:
                raise api_error(
                    "import_port_ref_not_found",
                    **_row("link", index=idx),
                    field="peer_port_ref",
                    ref=lk.peer_port_ref,
                )
            if lk.peer_port_ref == lk.port_ref:
                raise api_error("import_port_linked_to_self", **_row("link", index=idx))
        else:
            if lk.peer_interface_ref not in interface_ref_set:
                raise api_error(
                    "import_interface_ref_not_found",
                    **_row("link", index=idx),
                    field="peer_interface_ref",
                    ref=lk.peer_interface_ref,
                )
        far = ("port", lk.peer_port_ref) if has_port else ("interface", lk.peer_interface_ref)
        link_ends = {("port", lk.port_ref), far}
        if link_ends & cabled_ends:
            far_name = _port_of(lk.peer_port_ref) if has_port else _iface_name(lk.peer_interface_ref)
            warnings.add(
                f"Cable between {_port_of(lk.port_ref)} and {far_name} dropped — "
                "a port or an interface has one cable, and one of these has another"
            )
            continue
        cabled_ends |= link_ends
        kept_links.append(lk)
    payload.appliance_links = kept_links

    # ---- Host-link cross-refs (#74) ----
    # "Cabled at most once" spans appliance_links + host_links: an interface
    # used as an appliance-link host peer may not also be a host-link endpoint,
    # and no interface may appear in two host links.
    appliance_peer_iface_refs = {
        lk.peer_interface_ref
        for lk in payload.appliance_links
        if lk.peer_interface_ref is not None
    }
    seen_hostlink_iface_refs: set[str] = set()
    # No union of the two per row: that is the square of the document (#570).
    kept_host_links = []
    for idx, hl in enumerate(payload.host_links):
        for ref in (hl.interface_a_ref, hl.interface_b_ref):
            if ref not in interface_ref_set:
                raise api_error(
                    "import_interface_ref_not_found",
                    **_row("host_link", index=idx),
                    field="interface_ref",
                    ref=ref,
                )
        if hl.interface_a_ref == hl.interface_b_ref:
            raise api_error("import_interface_linked_to_self", **_row("host_link", index=idx))
        ends = {hl.interface_a_ref, hl.interface_b_ref}
        if ends & appliance_peer_iface_refs or ends & seen_hostlink_iface_refs:
            names = " and ".join(_iface_name(r) for r in (hl.interface_a_ref, hl.interface_b_ref))
            warnings.add(f"Cable between {names} dropped — an interface has one cable, and one of these has another")
            continue
        seen_hostlink_iface_refs |= ends
        kept_host_links.append(hl)
    payload.host_links = kept_host_links
    _check_paths(payload)

    # ---- Interface→bridge cross-refs (#75) ----
    # The source must be a VM interface; the bridge must be on one of the VM's
    # eligible parent nodes. Many-to-many — no cabled-once check.
    iface_host_by_ref = {
        iface.ref: iface.host_ref
        for iface in payload.interfaces
        if iface.ref is not None
    }
    parent_refs_by_host = {
        h.ref: set(
            h.parent_host_refs
            or ([h.parent_host_ref] if h.parent_host_ref else [])
        ) - dropped_parent_refs.get(h.ref, set())
        for h in payload.hosts
    }
    kept_bridges = []
    for idx, ib in enumerate(payload.interface_bridges):
        for ref in (ib.vm_interface_ref, ib.bridge_interface_ref):
            if ref not in interface_ref_set:
                raise api_error(
                    "import_interface_ref_not_found",
                    **_row("interface_bridge", index=idx),
                    field="interface_ref",
                    ref=ref,
                )
        if ib.vm_interface_ref == ib.bridge_interface_ref:
            raise api_error("import_bridge_attach_self", **_row("interface_bridge", index=idx))
        vm_host_ref = iface_host_by_ref[ib.vm_interface_ref]
        bridge_host_ref = iface_host_by_ref[ib.bridge_interface_ref]
        # A host is never its own parent, so this covers the same-host case.
        if (
            host_kind_by_ref.get(vm_host_ref) != "virtual"
            or bridge_host_ref not in parent_refs_by_host.get(vm_host_ref, set())
        ):
            warnings.add(
                f"Bridge of {_iface_name(ib.vm_interface_ref)} on {_iface_name(ib.bridge_interface_ref)} "
                "dropped — the bridge must be on a node the VM can run on"
            )
            continue
        kept_bridges.append(ib)
    payload.interface_bridges = kept_bridges

    # ---- Bonds cross-refs ----
    _check_unique([b.ref for b in payload.bonds], "bond")
    # member ref -> its parent ref, to verify a bond's members share its parent.
    port_parent_ref = {p.ref: p.appliance_ref for p in payload.appliance_ports}
    iface_parent_ref = {
        iface.ref: iface.host_ref
        for iface in payload.interfaces
        if iface.ref is not None
    }
    for b in payload.bonds:
        if (b.appliance_ref is None) == (b.host_ref is None):
            raise api_error("import_bond_parent_ambiguous", **_row("bond", b.name))
        if b.appliance_ref is not None:
            if b.appliance_ref not in appliance_refs:
                raise api_error(
                    "import_appliance_ref_not_found",
                    **_row("bond", b.name),
                    field="appliance_ref",
                    ref=b.appliance_ref,
                )
            for mref in b.member_refs:
                if mref not in port_refs:
                    raise api_error("import_bond_member_not_port", **_row("bond", b.name), ref=mref)
                if port_parent_ref.get(mref) != b.appliance_ref:
                    raise api_error("import_bond_member_other_appliance", **_row("bond", b.name), ref=mref)
        else:
            if b.host_ref not in host_refs:
                raise api_error("import_host_ref_not_found", **_row("bond", b.name), field="host_ref", ref=b.host_ref)
            for mref in b.member_refs:
                if mref not in interface_ref_set:
                    raise api_error("import_bond_member_not_interface", **_row("bond", b.name), ref=mref)
                if iface_parent_ref.get(mref) != b.host_ref:
                    raise api_error("import_bond_member_other_host", **_row("bond", b.name), ref=mref)
        if b.interface_ref is not None:
            if b.appliance_ref is not None:
                raise api_error("import_bond_device_on_appliance", **_row("bond", b.name))
            if b.interface_ref not in interface_ref_set:
                raise api_error("import_bond_device_not_interface", **_row("bond", b.name), ref=b.interface_ref)
            if iface_parent_ref.get(b.interface_ref) != b.host_ref:
                raise api_error("import_bond_device_other_host", **_row("bond", b.name), ref=b.interface_ref)
            if b.interface_ref in b.member_refs:
                raise api_error("import_bond_device_is_member", **_row("bond", b.name), ref=b.interface_ref)
    device_refs = [b.interface_ref for b in payload.bonds if b.interface_ref is not None]
    if len(set(device_refs)) != len(device_refs):
        raise api_error("import_bond_device_shared")
    member_refs_all = {m for b in payload.bonds for m in b.member_refs}
    for dref in device_refs:
        if dref in member_refs_all:
            raise api_error("import_bond_device_in_bond", ref=dref)

    # ---- Wireless connections (#204): the API's rules, document-wide ----
    net_wifi_refs = {n.ref: set(n.wifi_refs) for n in payload.networks}
    net_site_ref = {n.ref: n.site_ref for n in payload.networks}
    host_kind_ref = {h.ref: h.kind for h in payload.hosts}
    ap_wifi_refs = {a.ref: set(a.wifi_refs) for a in payload.appliances}
    bond_device_refs = set(device_refs)
    bonded_refs = member_refs_all | bond_device_refs

    def _drop_port(iface: InterfaceIn, why: str) -> None:
        if iface.media is None and iface.speed is None:
            return
        warnings.add(
            f"Interface {hostname_by_ref[iface.host_ref]} {iface.name or '(unnamed)'}: "
            f"port type and speed dropped — {why}"
        )
        iface.media = iface.speed = None

    for idx, iface in enumerate(payload.interfaces):
        what = _row("interface", iface.name, idx)
        # Only a physical host's own port takes PoE (#583), as the API.
        if iface.poe_needed is not None and (
            host_kind_ref.get(iface.host_ref) == "virtual" or iface.ref in bond_device_refs
        ):
            raise api_error("import_row_invalid", **what, message="Only a physical host's network port takes PoE")
        # Nor a type or a speed (#726): dropped, not refused, because the version
        # before it can leave them on such a row while both are serving.
        if host_kind_ref.get(iface.host_ref) == "virtual":
            _drop_port(iface, "a VM has no port of its own")
        elif iface.ref is not None and iface.ref in bond_device_refs:
            _drop_port(iface, "a bond has the ports of its members")
        if iface.wifi_ref is None:
            if iface.wifi_ap_refs:
                raise api_error("import_ap_without_wifi", **what)
            continue
        if iface.wifi_ref not in wifi_refs:
            raise api_error("import_connection_wifi_ref_not_found", **what, ref=iface.wifi_ref)
        if iface.network_ref is None or iface.wifi_ref not in net_wifi_refs.get(iface.network_ref, ()):
            raise api_error("import_wifi_network_mismatch", **what)
        if host_kind_ref.get(iface.host_ref) == "virtual":
            warnings.add(
                f"Interface {hostname_by_ref[iface.host_ref]} {iface.name or '(unnamed)'}: "
                "Wi-Fi dropped — a VM is bridged, never on a Wi-Fi"
            )
            iface.wifi_ref, iface.wifi_ap_refs = None, []
            continue
        # Two requests at once could leave these (#726).
        if iface.ref is not None and iface.ref in bonded_refs:
            warnings.add(
                f"Interface {_iface_name(iface.ref)}: "
                "Wi-Fi dropped — a bond and its members are cabled, not on a Wi-Fi"
            )
            iface.wifi_ref, iface.wifi_ap_refs = None, []
            continue
        if iface.ref is not None and (iface.ref in appliance_peer_iface_refs or iface.ref in seen_hostlink_iface_refs):
            warnings.add(
                f"Interface {_iface_name(iface.ref)}: "
                "Wi-Fi dropped — it has a cable, and an interface has one or the other"
            )
            iface.wifi_ref, iface.wifi_ap_refs = None, []
            continue
        _drop_port(iface, "an interface on a Wi-Fi has none")
        for ap_ref in iface.wifi_ap_refs:
            ap = appliance_by_ref.get(ap_ref)
            if ap is None or not broadcasts(ap):
                raise api_error("import_wifi_ap_not_ap", **what, ref=ap_ref)
            if iface.wifi_ref not in ap_wifi_refs[ap_ref]:
                raise api_error("import_wifi_ap_not_broadcasting", **what)
            if ap.site_ref != net_site_ref.get(iface.network_ref):
                raise api_error("import_wifi_ap_other_site", **what)

    # Document-level IP-in-network uniqueness: an IP can appear at most
    # once per (network_ref) across BOTH interfaces and vips. This catches
    # a malformed payload before we even touch the DB.
    seen_ips_per_net: dict[str, set[str]] = {}
    for iface in payload.interfaces:
        # IP-less interfaces (NULL ip) never collide — SQLite treats NULL as
        # distinct, so skip them entirely. Network-less interfaces have no
        # IP either (enforced above).
        if iface.ip is None or iface.network_ref is None:
            continue
        bucket = seen_ips_per_net.setdefault(iface.network_ref, set())
        if iface.ip in bucket:
            raise api_error("import_duplicate_ip_interface", ip=iface.ip, network_ref=iface.network_ref)
        bucket.add(iface.ip)
    for v in payload.vips:
        bucket = seen_ips_per_net.setdefault(v.network_ref, set())
        if v.ip in bucket:
            raise api_error("import_duplicate_ip_vip", ip=v.ip, network_ref=v.network_ref)
        bucket.add(v.ip)
    # Appliances' addresses participate in the same per-network uniqueness
    # pool (mirrors find_ip_collision_in_network on the CRUD path).
    for _, network_ref_, ip in _appliance_ips(payload):
        bucket = seen_ips_per_net.setdefault(network_ref_, set())
        if ip in bucket:
            raise api_error("import_duplicate_ip_management", ip=ip, network_ref=network_ref_)
        bucket.add(ip)

    # --------------------------------------------------------------
    # 2. Cross-field validation (re-uses the same helpers as the
    #    individual CRUD endpoints)
    # --------------------------------------------------------------
    for n in payload.networks:
        try:
            assert_network_coherent(
                n.subnet, n.dhcp_start, n.dhcp_end, n.gateway
            )
        except ValueError as e:
            raise api_error("import_row_invalid", **_row("network", n.subnet), message=str(e))

    for idx, iface in enumerate(payload.interfaces):
        if iface.ip is None or iface.network_ref is None:
            continue
        _warn_if_outside(_row("interface", iface.name, idx), iface.ip, iface.network_ref)

    for idx, v in enumerate(payload.vips):
        _warn_if_outside(_row("vip", v.hostname, idx), v.ip, v.network_ref)

    # An appliance's address inside its network's subnet; the gateway is
    # allowed (an appliance often IS the gateway). Collisions were handled
    # above in the per-network uniqueness pool.
    for name, network_ref_, ip in _appliance_ips(payload):
        _warn_if_outside(_row("appliance", name), ip, network_ref_)

    # The vault is the admin's, from a browser, as in its own routes (#351): a
    # token may restore the data under it, never switch it on, change it or
    # switch it off.
    vault = payload.wifi_vault.model_dump() if payload.wifi_vault else None
    if vault != (get_vault(session, ctx) or None):
        require_browser_session(request, "workspace_admin_browser_only")

    # --------------------------------------------------------------
    # 3. Replace mode: wipe existing data first
    # --------------------------------------------------------------
    if replace:
        # DB-level cascades take care of the rest:
        #   Site → Network → Interface, Vip; InLineDevice → its steps
        #   Host → Interface, HostLabel, HostParent (as VM or as parent)
        #   Interface → host_link, interface_bridge (all endpoints CASCADE), so
        #          host-host links and bridge attachments go when their
        #          interfaces do (via the Host cascade above)
        #   Label → HostLabel
        #   Wifi → network_wifi (already gone with the networks, via Site)
        #   Cluster → sets Host.cluster_id and Vip.cluster_id to NULL (same)
        #   NetworkAppliance → cascades to its ports → links, and clears
        #          appliance_wifi (deleted explicitly so it goes regardless of
        #          the Site cascade order).
        #   Bond → deleted explicitly (SET NULL on members); also cascades
        #          from its appliance/host, but we don't rely on order.
        if ctx.tenant_id is not None:
            hold_wifi_links(session, tenant_id=ctx.tenant_id)
        else:
            hold_wifi_links(session, user_id=ctx.user_id, tenant_id=None)
        # One DELETE per table, no row loaded (a site carries its photo).
        # Overlays (members and routes cascade), then the mesh networks
        # they owned: a mesh network has no Site to go with (#343).
        session.exec(scope_list(delete(Overlay), Overlay, ctx))
        session.exec(scope_list(delete(Network), Network, ctx).where(Network.kind == NETWORK_KIND_MESH))
        for model in (Bond, NetworkAppliance, Host, Site, Label, Wifi, Cluster, Page):
            session.exec(scope_list(delete(model), model, ctx))
    else:
        # Non-destructive mode: only allow import on an empty workspace.
        # OWNED_MODELS is the shared full list of per-user-owned tables
        # (models.py) — checking all of them costs a handful of LIMIT 1
        # queries and can never silently miss a newly added table.
        for table in OWNED_MODELS:
            existing = session.exec(
                scope_list(select(table), table, ctx)
            ).first()
            if existing:
                raise api_error("import_workspace_not_empty")

    # --------------------------------------------------------------
    # 4. Insert in dependency order, building ref → new UUID maps
    #
    # Every id is known before its row is written (`default_factory`), so
    # rows go out in batches. What a row points at must be written by an
    # earlier flush: the models declare no relationship(), so inside one
    # flush nothing orders a table before another — hence a flush after each
    # kind of row, and a row's links in a loop of their own. A value that
    # needs a later row is an UPDATE by primary key.
    # --------------------------------------------------------------
    add = _batched_add(session)
    site_uuid: dict[str, UUID] = {}
    wifi_uuid: dict[str, UUID] = {}
    label_uuid: dict[str, UUID] = {}
    cluster_uuid: dict[str, UUID] = {}
    network_uuid: dict[str, UUID] = {}
    host_uuid: dict[str, UUID] = {}
    interface_uuid: dict[str, UUID] = {}
    appliance_uuid: dict[str, UUID] = {}
    appliance_rows: dict[str, NetworkAppliance] = {}
    port_uuid: dict[str, UUID] = {}
    vip_uuid: dict[str, UUID] = {}
    vip_ids: list[UUID] = []

    # Colours already in the scope (a merge import keeps the existing sites).
    site_colors = Counter(session.exec(scope_list(select(Site.color), Site, ctx)).all())
    for s in payload.sites:
        row = Site(
            tenant_id=tenant_id,
            **owner,
            name=s.name,
            description=s.description,
            latitude=s.latitude,
            longitude=s.longitude,
            image_base64=s.image_base64,
            icon_emoji=s.icon_emoji,
            download_mbps=s.download_mbps,
            upload_mbps=s.upload_mbps,
            speedtest_expected=s.speedtest_expected,
            cloud=s.cloud,
            region=s.region,
            zone=s.zone,
            color=s.color or next_site_color(site_colors),
        )
        site_colors[row.color] += 1
        add(row)
        site_uuid[s.ref] = row.id
    session.flush()

    # The document's vault replaces the scope's: a replace import has just
    # wiped the Wi-Fis it guarded, a merge one only runs on an empty scope —
    # either way no stored password is left under the old key.
    set_vault(session, ctx, vault)
    for w in payload.wifis:
        row = Wifi(
            tenant_id=tenant_id,
            **owner,
            ssid=w.ssid,
            description=w.description,
            password=w.password,
            band=w.band,
            security=w.security,
        )
        add(row)
        wifi_uuid[w.ref] = row.id
    session.flush()

    for l in payload.labels:
        row = Label(
            tenant_id=tenant_id,
            **owner,
            name=l.name,
            description=l.description,
        )
        add(row)
        label_uuid[l.ref] = row.id
    session.flush()

    for c in payload.clusters:
        row = Cluster(
            tenant_id=tenant_id,
            **owner,
            name=c.name,
            description=c.description,
        )
        add(row)
        cluster_uuid[c.ref] = row.id
    session.flush()

    for n in payload.networks:
        row = Network(
            tenant_id=tenant_id,
            **owner,
            subnet=n.subnet,
            description=n.description,
            gateway=n.gateway,
            dhcp_start=n.dhcp_start,
            dhcp_end=n.dhcp_end,
            dhcp_dns=n.dhcp_dns,
            vlan=n.vlan,
            kind=n.kind,
            site_id=site_uuid[n.site_ref] if n.site_ref is not None else None,
            external_source=n.external_source,
            external_id=n.external_id,
            no_way_out=n.no_way_out,
            scan_ignores_pool=n.scan_ignores_pool,
        )
        add(row)
        network_uuid[n.ref] = row.id
    session.flush()
    for n in payload.networks:
        for wref in set(n.wifi_refs):
            add(NetworkWifi(network_id=network_uuid[n.ref], wifi_id=wifi_uuid[wref]))
        for i in n.scan_ignores:
            add(NetworkScanIgnore(network_id=network_uuid[n.ref], mac=i.mac, ip=i.ip, note=i.note))

    # Pass 1: insert hosts WITHOUT parent_host_id (so we have an id for
    # every host before any inter-host FK is set, regardless of order).
    for h in payload.hosts:
        row = Host(
            tenant_id=tenant_id,
            **owner,
            hostname=h.hostname,
            description=h.description,
            kind=h.kind,
            role=h.role,
            ssh_options=h.ssh_options,
            cluster_id=cluster_uuid[h.cluster_ref] if h.cluster_ref else None,
            external_source=h.external_source,
            external_id=h.external_id,
        )
        add(row)
        host_uuid[h.ref] = row.id
    session.flush()
    for h in payload.hosts:
        for lref in set(h.label_refs):
            add(HostLabel(host_id=host_uuid[h.ref], label_id=label_uuid[lref]))

    # Pass 2: resolve the eligible HA parent set + primary → real UUIDs (#69).
    # Insert HostParent rows for every member, and set parent_host_id to the
    # primary when the document names one that survived. No primary means the
    # current node is UNKNOWN and stays unknown (#133) — inventing one here
    # would fabricate a fact the export never claimed.
    # Legacy docs with only parent_host_ref → set = [parent_host_ref].
    primaries: list[dict] = []
    for h in payload.hosts:
        eff_parent_refs = h.parent_host_refs or (
            [h.parent_host_ref] if h.parent_host_ref else []
        )
        if not eff_parent_refs:
            continue
        # Minus the links the cross-ref pass dropped (see `warnings`).
        dropped = dropped_parent_refs.get(h.ref, set())
        deduped = [p for p in dict.fromkeys(eff_parent_refs) if p not in dropped]
        if not deduped:
            continue
        for pref in deduped:
            add(
                HostParent(
                    vm_host_id=host_uuid[h.ref],
                    parent_host_id=host_uuid[pref],
                )
            )
        if h.parent_host_ref and h.parent_host_ref in deduped:
            primaries.append({"id": host_uuid[h.ref], "parent_host_id": host_uuid[h.parent_host_ref]})
    _update_by_id(session, Host, primaries)

    # Aligned with `payload.interfaces`: a row may have no ref.
    iface_ids: list[UUID] = []
    for iface in payload.interfaces:
        row = Interface(
            tenant_id=tenant_id,
            **owner,
            name=iface.name,
            ip=iface.ip,
            mac=iface.mac,
            tagged=iface.tagged,
            poe_needed=iface.poe_needed,
            media=iface.media,
            speed=iface.speed,
            position=iface.position,
            addressing=(
                iface.addressing
                if iface.addressing is not None
                else ("static" if iface.ip is not None else "none")
            ),
            host_id=host_uuid[iface.host_ref],
            network_id=(
                network_uuid[iface.network_ref] if iface.network_ref else None
            ),
            wifi_id=wifi_uuid[iface.wifi_ref] if iface.wifi_ref else None,
        )
        add(row)
        iface_ids.append(row.id)
        # Record the id (set by default_factory at construction) so appliance
        # links can target this interface. Only refs that were present.
        if iface.ref is not None:
            interface_uuid[iface.ref] = row.id

    # Flush so interface rows exist in the DB before any link (appliance_link
    # peer_interface_id OR host_link endpoints) references them — otherwise an
    # import with links but no appliances would hit a FK error, since there'd
    # be no intervening flush before the link inserts.
    session.flush()

    # Second pass: resolve intra-host bridge pointers (vmbr0 → vlan69) now that
    # every interface has a fresh UUID — the target may appear later in the doc.
    _update_by_id(session, Interface, [
        {"id": iface_id, "bridged_to_interface_id": interface_uuid[iface.bridged_to_ref]}
        for iface, iface_id in zip(payload.interfaces, iface_ids, strict=True)
        if iface.bridged_to_ref is not None
    ])

    for v in payload.vips:
        row = Vip(
            tenant_id=tenant_id,
            **owner,
            hostname=v.hostname,
            description=v.description,
            ip=v.ip,
            mac=v.mac,
            network_id=network_uuid[v.network_ref],
            cluster_id=cluster_uuid[v.cluster_ref] if v.cluster_ref else None,
            external_source=v.external_source,
            external_id=v.external_id,
        )
        add(row)
        vip_ids.append(row.id)
        if v.ref is not None:
            vip_uuid[v.ref] = row.id

    for t in payload.site_vpns:
        row = SiteVpn(
            tenant_id=tenant_id,
            **owner,
            site_a_id=site_uuid[t.site_a_ref],
            site_b_id=site_uuid[t.site_b_ref],
            ip_a=t.ip_a,
            ip_b=t.ip_b,
        )
        add(row)

    # Appliances → ports → appliance_wifi (inline) → links. Inserted after
    # interfaces so links can target host interfaces by their fresh UUIDs.
    for a in payload.appliances:
        row = NetworkAppliance(
            tenant_id=tenant_id,
            **owner,
            kind=a.kind,
            name=a.name,
            model=a.model,
            description=a.description,
            site_id=site_uuid[a.site_ref],
            management_ip=a.management_ip,
            management_mac=a.management_mac,
            management_network_id=(
                network_uuid[a.management_network_ref]
                if a.management_network_ref
                else None
            ),
            managed=a.managed,
            poe_needed=a.poe_needed,
            external_source=a.external_source,
            external_id=a.external_id,
            virtual=a.virtual,
            integrated_ap=a.integrated_ap,
            ranges=a.ranges or None,
            parent_host_id=host_uuid[a.parent_ref] if a.parent_ref is not None else None,
            panel_layout=a.panel_layout.model_dump() if a.panel_layout else None,
        )
        add(row)
        appliance_uuid[a.ref] = row.id
        appliance_rows[a.ref] = row
    session.flush()
    # Once every appliance exists: an uplink may be listed after what it carries.
    for a in payload.appliances:
        if a.wireless_uplink_ref is not None:
            appliance_rows[a.ref].wireless_uplink_id = appliance_uuid[a.wireless_uplink_ref]
        if a.cloud_network_ref is not None:
            appliance_rows[a.ref].cloud_network_id = appliance_uuid[a.cloud_network_ref]
    _update_by_id(session, Network, [
        {
            "id": network_uuid[n.ref], "cloud_network_id": appliance_uuid.get(n.cloud_network_ref),
            "way_out_id": appliance_uuid.get(n.way_out_ref),
        }
        for n in payload.networks if n.cloud_network_ref is not None or n.way_out_ref is not None
    ])
    for a in payload.appliances:
        for ref in a.parent_refs:
            add(ApplianceParent(appliance_id=appliance_uuid[a.ref], host_id=host_uuid[ref]))
        for wref in set(a.wifi_refs):
            add(
                ApplianceWifi(appliance_id=appliance_uuid[a.ref], wifi_id=wifi_uuid[wref])
            )

    # The APs an interface joins (#204, #363) — the appliances exist now.
    for iface, iface_id in zip(payload.interfaces, iface_ids, strict=True):
        for ap_ref in set(iface.wifi_ap_refs):
            add(InterfaceWifiAp(interface_id=iface_id, appliance_id=appliance_uuid[ap_ref]))

    for p in payload.appliance_ports:
        row = AppliancePort(
            tenant_id=tenant_id,
            **owner,
            appliance_id=appliance_uuid[p.appliance_ref],
            number=p.number,
            printed_number=p.printed_or_number(appliance_kind_by_ref.get(p.appliance_ref)),
            number_prefix=p.number_prefix,
            label=p.label,
            speed=p.speed,
            media=p.media,
            poe=p.poe,
            poe_standard=p.poe_standard,
            poe_needed=p.poe_needed,
            role=p.role,
            untagged_vlan=p.untagged_vlan,
            tagged_vlans=p.tagged_vlans,
            mac=p.mac,
        )
        add(row)
        port_uuid[p.ref] = row.id
    session.flush()
    for p in payload.appliance_ports:
        for ref in p.bridge_refs:
            add(AppliancePortBridge(port_id=port_uuid[p.ref], bridge_interface_id=interface_uuid[ref]))
    for a in payload.appliances:
        for x in a.addresses:
            add(ApplianceAddress(
                network_id=network_uuid[x.network_ref], ip=x.ip, appliance_id=appliance_uuid[a.ref],
                port_id=port_uuid[x.port_ref] if x.port_ref is not None else None,
            ))

    # Every access point has its intrinsic uplink (port 0). Documents from
    # before it existed carry none — add it, owned like the AP.
    ap_ids_with_uplink = {
        p_in.appliance_ref for p_in in payload.appliance_ports
        if p_in.number == AP_UPLINK_PORT_NUMBER
    }
    for a_in in payload.appliances:
        if a_in.kind == "ap" and a_in.ref not in ap_ids_with_uplink:
            add(
                AppliancePort(
                    **intrinsic_uplink_values(
                        appliance_uuid[a_in.ref],
                        user_id=owner.get("user_id"),
                        tenant_id=tenant_id,
                        created_by_token_id=owner.get("created_by_token_id"),
                    )
                )
            )
    session.flush()

    in_line_uuid: dict[str, UUID] = {}
    for d in payload.in_line_devices:
        row = InLineDevice(
            tenant_id=tenant_id, **owner, site_id=site_uuid[d.site_ref], **d.model_dump(exclude={"ref", "site_ref"}),
        )
        add(row)
        in_line_uuid[d.ref] = row.id
    # Cables and lines with a path, written once all of them exist.
    passing: list[tuple[str, UUID, list[PathStepRefIn]]] = []

    uplink_ids: list[UUID] = []
    for u in payload.uplinks:
        row = Uplink(
            tenant_id=tenant_id, **owner,
            port_id=port_uuid[u.port_ref] if u.port_ref is not None else None,
            interface_id=interface_uuid[u.interface_ref] if u.interface_ref is not None else None,
            **u.model_dump(exclude={"ref", "port_ref", "interface_ref", "public_address", "path"}),
        )
        add(row)
        uplink_ids.append(row.id)
        passing.append(("uplink_id", row.id, u.path))

    for lk in payload.appliance_links:
        row = ApplianceLink(
            tenant_id=tenant_id,
            **owner,
            port_id=port_uuid[lk.port_ref],
            peer_port_id=(
                port_uuid[lk.peer_port_ref] if lk.peer_port_ref else None
            ),
            peer_interface_id=(
                interface_uuid[lk.peer_interface_ref]
                if lk.peer_interface_ref
                else None
            ),
        )
        add(row)
        passing.append(("appliance_link_id", row.id, lk.path))

    # Host-to-host links — after interfaces exist. Canonicalize ordering so the
    # pair constraint holds (interface_a_id < interface_b_id as strings).
    for hl in payload.host_links:
        a_id = interface_uuid[hl.interface_a_ref]
        b_id = interface_uuid[hl.interface_b_ref]
        if str(a_id) >= str(b_id):
            a_id, b_id = b_id, a_id
            hl.path = hl.path[::-1]
        row = HostLink(
            tenant_id=tenant_id,
            **owner,
            interface_a_id=a_id,
            interface_b_id=b_id,
        )
        add(row)
        passing.append(("host_link_id", row.id, hl.path))
    session.flush()
    for column, cable_id, path in passing:
        for n, step in enumerate(path):
            add(InLineStep(
                device_id=in_line_uuid[step.device_ref], position=step.position, step=n, **{column: cable_id},
            ))

    # Interface→bridge attachments (#75) — after interfaces and parents exist.
    for ib in payload.interface_bridges:
        add(
            InterfaceBridge(
                tenant_id=tenant_id,
                **owner,
                vm_interface_id=interface_uuid[ib.vm_interface_ref],
                bridge_interface_id=interface_uuid[ib.bridge_interface_ref],
            )
        )

    # Bonds — after appliances/ports and interfaces, so member ids exist.
    # Membership is set by stamping bond_id on each member row.
    bond_ids: list[UUID] = []
    for bd in payload.bonds:
        row = Bond(
            tenant_id=tenant_id,
            **owner,
            name=bd.name,
            mode=bd.mode,
            appliance_id=(
                appliance_uuid[bd.appliance_ref] if bd.appliance_ref else None
            ),
            host_id=host_uuid[bd.host_ref] if bd.host_ref else None,
        )
        add(row)
        bond_ids.append(row.id)
    session.flush()
    bond_devices: dict[UUID, dict] = {}
    port_members: dict[UUID, dict] = {}
    iface_members: dict[UUID, dict] = {}
    for bd, bond_id in zip(payload.bonds, bond_ids, strict=True):
        # Host bonds: the device interface. Link the exported row when the
        # document names one; otherwise (pre-device documents) create an
        # IP-less `bond0` so the invariant "every host bond has a device"
        # holds for imported data too.
        if bd.host_ref is not None:
            if bd.interface_ref is not None:
                dev_id = interface_uuid[bd.interface_ref]
                bond_devices[dev_id] = {"id": dev_id, "represents_bond_id": bond_id}
            else:
                add(
                    Interface(
                        tenant_id=tenant_id,
                        **owner,
                        name=bd.name,
                        host_id=host_uuid[bd.host_ref],
                        addressing="none",
                        represents_bond_id=bond_id,
                    )
                )
        # `member_refs` is in bond order (the export emits it that way);
        # the position is the member's bond_order.
        members, ids = (
            (port_members, port_uuid) if bd.appliance_ref is not None else (iface_members, interface_uuid)
        )
        for position, mref in enumerate(bd.member_refs):
            members[ids[mref]] = {"id": ids[mref], "bond_id": bond_id, "bond_order": position}
    session.flush()
    _update_by_id(session, Interface, list(bond_devices.values()))
    _update_by_id(session, Interface, list(iface_members.values()))
    _update_by_id(session, AppliancePort, list(port_members.values()))

    # ---- overlays: last, so every host / network / site FK target exists
    overlay_uuid: dict[str, UUID] = {}
    for o in payload.overlays:
        row = Overlay(
            tenant_id=tenant_id,
            **owner,
            name=o.name,
            provider=o.provider,
            topology=o.topology,
            description=o.description,
            subnet=o.subnet,
            network_id=network_uuid[o.network_ref] if o.network_ref else None,
        )
        add(row)
        overlay_uuid[o.ref] = row.id
    session.flush()

    overlay_member_uuid: dict[str, UUID] = {}
    for m in payload.overlay_members:
        row = OverlayMember(
            tenant_id=tenant_id,
            **owner,
            overlay_id=overlay_uuid[m.overlay_ref],
            host_id=host_uuid[m.host_ref] if m.host_ref else None,
            appliance_id=appliance_uuid[m.appliance_ref] if m.appliance_ref else None,
            name=m.name,
            kind=m.kind,
            overlay_ip=m.overlay_ip,
            is_router=m.is_router,
            connected=m.connected,
            last_seen=m.last_seen,
            client_version=m.client_version,
        )
        add(row)
        overlay_member_uuid[m.ref] = row.id
    session.flush()

    for r in payload.overlay_routes:
        add(
            OverlayRoute(
                tenant_id=tenant_id,
                **owner,
                overlay_id=overlay_uuid[r.overlay_ref],
                subnet=r.subnet,
                name=r.name,
                site_id=site_uuid[r.site_ref],
                network_id=network_uuid[r.network_ref] if r.network_ref else None,
                router_member_id=overlay_member_uuid[r.router_member_ref],
                metric=r.metric,
                masquerade=r.masquerade,
                enabled=r.enabled,
            )
        )

    # Reservations last: one whose address an imported owner holds was
    # consumed by it (#246), and is skipped like the API would have.
    owned_by_ref = {(i.network_ref, i.ip) for i in payload.interfaces if i.network_ref and i.ip}
    owned_by_ref |= {(v.network_ref, v.ip) for v in payload.vips}
    owned_by_ref |= {(network_ref_, ip) for _, network_ref_, ip in _appliance_ips(payload)}
    for r in payload.ip_reservations:
        if (r.network_ref, r.ip) in owned_by_ref:
            continue
        owned_by_ref.add((r.network_ref, r.ip))
        add(
            IpReservation(
                tenant_id=tenant_id,
                **owner,
                network_id=network_uuid[r.network_ref],
                ip=r.ip,
                note=r.note,
            )
        )

    _insert_pages(session, ctx, payload.pages, {
        "site": site_uuid, "network": network_uuid, "host": host_uuid, "appliance": appliance_uuid,
        "vip": vip_uuid, "cluster": cluster_uuid, "wifi": wifi_uuid, "in-line-device": in_line_uuid,
    }, warnings)

    # After everything a line's site is derived from.
    session.flush()
    address_count = _insert_public_addresses(
        session, ctx, payload, warnings, site_uuid, uplink_ids, interface_uuid, vip_uuid, port_uuid, appliance_uuid
    )
    session.add_all(
        VipAppliance(vip_id=vip_id, appliance_id=appliance_uuid[ref])
        for vip_id, v in zip(vip_ids, payload.vips) for ref in v.appliance_refs or ()
    )
    session.flush()
    record_deduced_routers(
        session, ctx, [vip_id for vip_id, v in zip(vip_ids, payload.vips) if v.appliance_refs is None]
    )

    imported = {
        "sites": len(payload.sites),
        "wifis": len(payload.wifis),
        "labels": len(payload.labels),
        "clusters": len(payload.clusters),
        "networks": len(payload.networks),
        "hosts": len(payload.hosts),
        "interfaces": len(payload.interfaces),
        "vips": len(payload.vips),
        "ip_reservations": len(payload.ip_reservations),
        "public_addresses": address_count,
        "site_vpns": len(payload.site_vpns),
        "appliances": len(payload.appliances),
        "appliance_ports": len(payload.appliance_ports),
        "in_line_devices": len(payload.in_line_devices),
        "uplinks": len(payload.uplinks),
        "appliance_links": len(payload.appliance_links),
        "host_links": len(payload.host_links),
        "interface_bridges": len(payload.interface_bridges),
        "bonds": len(payload.bonds),
        "overlays": len(payload.overlays),
        "overlay_members": len(payload.overlay_members),
        "overlay_routes": len(payload.overlay_routes),
        "pages": len(payload.pages),
    }

    # Tenant-scope imports are audited (security event; counts + replace in
    # metadata). Personal-scope imports are not. Staged in this same
    # transaction so it commits atomically with the imported rows.
    if ctx.tenant_id is not None:
        actor_user_id, actor_token_id, actor_label = actor_from_ctx(ctx)
        record_audit(
            session,
            category="security",
            action="data.import",
            tenant_id=ctx.tenant_id,
            actor_user_id=actor_user_id,
            actor_token_id=actor_token_id,
            actor_label=actor_label,
            metadata={"replaced": replace, **imported},
            **request_fields(request),
        )
        request.state.audit_handled = True

    session.commit()

    return {
        "status": "ok",
        "replaced": replace,
        "imported": imported,
        "warnings": warnings.listed(),
    }
