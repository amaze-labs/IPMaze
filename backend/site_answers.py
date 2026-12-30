"""What is left of an answer to somebody kept to some sites (#742), on its way
out. The filter of `site_access.py` leaves out the rows; an id kept in a row
they do see (the other end of a VPN) is still there, and so is the name of a
hidden record in an error.

An id they may not see is null, or left out of its list, and its field is named
in `_withheld`. So is a field that would look empty because its other end is
hidden: a port with a cable is never shown as free. And so is every Wi-Fi
password, there or not, unless this access reads them.
"""

from __future__ import annotations

import json
import re
from collections import defaultdict
from typing import Any, Optional

from fastapi import Request
from sqlmodel import Session

from api_errors import REGISTRY, api_error, template_fields
from dependencies import SAFE_METHODS, SITE_OWNED_ROUTES
from models import (
    ApplianceAddress, ApplianceLink, ApplianceParent, AppliancePortBridge, HostLink, HostParent,
    InterfaceBridge, NetworkAppliance,
)
from site_access import Limited, limit_session
from site_reach import Reach
from site_routes import check_site_route
from token_limits import WITHHELD

STATE_KEY = "site_access"
# The one POST that only reads.
READS = ("POST", "/api/token-limits/preview")

# Whose ids these are is no secret between the members of a workspace.
NOT_RECORDS = frozenset({"user_id", "tenant_id", "created_by_token_id", "default_tenant_id"})
# Free text that ends like an id: another system's.
NOT_IDS = frozenset({"external_id"})
_UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")

# What says something about the record a hidden id names, next to it.
SAID_WITH = {
    "site_a_id": ("ip_a",),
    "site_b_id": ("ip_b",),
    "peer_site_id": ("peer_ip", "name"),
    "network_id": ("ip",),
    "management_network_id": ("management_ip",),
}

# (table, this end, the other one, what an answer about this end calls it)
ENDS = (
    (HostLink, "interface_a_id", "interface_b_id", "cabled_to"),
    (HostLink, "interface_b_id", "interface_a_id", "cabled_to"),
    (ApplianceLink, "port_id", "peer_port_id", "peer"),
    (ApplianceLink, "peer_port_id", "port_id", "peer"),
    (ApplianceLink, "port_id", "peer_interface_id", "peer"),
    (ApplianceLink, "peer_interface_id", "port_id", "cabled_to"),
    (InterfaceBridge, "vm_interface_id", "bridge_interface_id", "bridges"),
    (AppliancePortBridge, "port_id", "bridge_interface_id", "bridges"),
    (HostParent, "vm_host_id", "parent_host_id", "parent_host_ids"),
    (HostParent, "parent_host_id", "vm_host_id", "guest_ids"),
    (ApplianceParent, "appliance_id", "host_id", "parents"),
    (ApplianceParent, "host_id", "appliance_id", "appliances"),
    (ApplianceAddress, "appliance_id", "network_id", "addresses"),
    (NetworkAppliance, "id", "management_network_id", "management_network"),
    (NetworkAppliance, "id", "management_network_id", "management_ip"),
    (NetworkAppliance, "id", "wireless_uplink_id", "wireless_path"),
    (NetworkAppliance, "wireless_uplink_id", "id", "wireless_aps"),
)

# The errors that keep their values: they repeat what was sent, or say a limit
# or a closed set. Any other may name a record: `tests/test_site_routes.py` has
# the list, and fails on a new one until somebody decides.
KEEPS_VALUES = frozenset("""
    account_deletion_proof_required active_until_invalid api_token_scope_invalid appliance_address_twice
    appliance_cloud_field appliance_kind_invalid appliance_ref_not_found audit_category_invalid
    bond_member_has_uplink bond_member_is_bond_device bond_member_not_appliance_port
    bond_member_not_host_interface bond_member_on_wifi bond_member_out_of_scope bond_mode_invalid
    cluster_ref_not_found dhcp_dns_invalid email_too_long emoji_too_long enum field_not_nullable
    greater_than greater_than_equal host_kind_invalid host_ref_not_found host_role_invalid
    image_base64_invalid image_too_large image_type_unsupported interface_addressing_invalid invalid_value
    inventory_label_not_found ip_already_reserved ip_is_broadcast_address ip_is_gateway ip_is_network_address
    ip_outside_subnet ip_used_by_appliance ip_used_by_interface ip_used_by_overlay_member
    ip_used_by_public_address ip_used_by_vip label_ref_not_found leaves_your_sites language_invalid less_than less_than_equal
    limited_token_empties limited_token_needs limited_token_own_alias limited_token_write literal_error
    member_ref_not_found network_kind_invalid network_ref_not_found overlay_member_kind_invalid
    overlay_name_taken overlay_topology_invalid page_link_invalid panel_align_invalid panel_block_all_holes
    panel_hole_outside_block panel_hole_port_connected panel_order_invalid panel_port_move_outside_layout
    panel_port_numbers_collide panel_printed_place_empty panel_printed_place_twice panel_too_many_ports
    parent_host_ref_not_found passkey_limit_reached password_too_short poe_needed_invalid
    port_cellular_wan_only port_media_invalid port_number_taken port_poe_copper_only port_poe_standard_invalid
    port_printed_number_taken port_role_invalid port_speed_invalid port_speed_media_mismatch
    public_address_host_bits public_address_use_list route_network_subnet_mismatch site_color_invalid
    site_ref_not_found ssh_option_malformed ssh_option_not_allowed ssh_option_repeated ssh_option_value_invalid
    ssh_options_too_long string_pattern_mismatch string_too_long string_too_short tenant_role_invalid
    token_limits_alias token_limits_not_writable token_limits_unknown token_role_invalid too_long too_short
    uplink_kind_invalid uplink_role_invalid vip_ref_not_found vlan_ranges_too_long wifi_band_invalid
    wifi_password_too_long wifi_ref_not_found wifi_security_invalid wifi_security_required wifi_vault_kdf_invalid
""".split())


def limit_to_sites(request: Request, session: Session, ctx: Any) -> None:
    """Holds this request to the sites of `ctx`, if it is kept to some: what it
    may call, what it reads, and what goes out (`site_answer`)."""
    if ctx.sites is None:
        return
    # First of all: from here on no answer leaves as it is.
    setattr(request.state, STATE_KEY, None)
    check_site_route(request)
    call = request.method, request.scope["route"].path_format
    setattr(request.state, STATE_KEY, limit_session(
        session, ctx.tenant_id, ctx.sites,
        writing=call[0] not in SAFE_METHODS and call != READS, reports=call in SITE_OWNED_ROUTES,
    ))


def site_answer(status: int, content_type: str, body: bytes, limited: Optional[Limited]) -> bytes:
    """`body` as this caller may have it."""
    if status >= 400:
        return _error(status, body)
    if limited is None:
        raise RuntimeError("an answer before the sites of this access are known")
    if limited.writing:
        raise RuntimeError("an answer with the filter still off: a write that didn't commit")
    if not body or content_type.startswith(("text/plain", "application/yaml")):
        return body  # text (metrics, inventories) is written from what the queries gave
    if not content_type.startswith("application/json"):
        raise RuntimeError(f"{content_type} in an answer about some sites")
    return _dump(_Scrubber(limited).clean(json.loads(body)))


def _dump(answer: Any) -> bytes:
    return json.dumps(answer, ensure_ascii=False, separators=(",", ":")).encode()


def _error(status: int, body: bytes) -> bytes:
    """The values of an error may name what they can't see; so may a sentence
    of its own. Its code stays, as the `reason`."""
    try:
        error = json.loads(body)
    except ValueError:
        return body
    code = error.get("code") if isinstance(error, dict) else None
    if code is None or code in KEEPS_VALUES or not (error.get("params") or _has_values(code)):
        return body
    left = api_error("details_withheld", status_code=status, reason=code)
    return _dump({"detail": left.detail, "code": left.code, "params": left.params})


def _has_values(code: str) -> bool:
    return code not in REGISTRY or bool(template_fields(REGISTRY[code][1]))


def hidden_ends(reach: Reach, seen: frozenset[str]) -> dict[str, set[str]]:
    """The records they see whose other end they don't: id -> its fields."""
    out: dict[str, set[str]] = defaultdict(set)
    for model, here, there, name in ENDS:
        for row in reach.rows[model].values():
            this, other = getattr(row, here), getattr(row, there)
            if this is not None and other is not None and str(this) in seen and str(other) not in seen:
                out[str(this)].add(name)
    return out


class _Scrubber:
    def __init__(self, limited: Limited):
        self.seen = frozenset(str(i) for ids in limited.visible.values() for i in ids)
        self.ends = hidden_ends(limited.reach, self.seen)
        self.never = frozenset() if limited.access.wifi_passwords else {"password"}

    def _hidden(self, value: Any) -> bool:
        """Whether this id names something they may not see. The drawings have
        longer ones, with several in them (`vpn:<id>`)."""
        return isinstance(value, str) and any(i not in self.seen for i in _UUID.findall(value.lower()))

    def _hidden_record(self, value: Any) -> bool:
        return isinstance(value, dict) and self._hidden(value.get("id"))

    def clean(self, value: Any) -> Any:
        if isinstance(value, list):
            return [self.clean(v) for v in value if not self._hidden_record(v)]
        if self._hidden_record(value):
            return None
        return self._fields(value) if isinstance(value, dict) else value

    def _fields(self, record: dict) -> dict:
        out: dict = {}
        withheld = set(record.get(WITHHELD, ()))
        for name, value in record.items():
            if name in NOT_RECORDS or name in NOT_IDS or name == WITHHELD:
                out[name] = value
            elif name.endswith("_id") and self._hidden(value):
                out[name] = None
                withheld.update((name, *SAID_WITH.get(name, ())))
            elif name.endswith("_ids") and isinstance(value, list):
                out[name] = [v for v in value if not self._hidden(v)]
                if len(out[name]) < len(value):
                    withheld.add(name)
            else:
                out[name] = self.clean(value)
                if self._hidden_record(value) or (isinstance(value, list) and any(map(self._hidden_record, value))):
                    withheld.add(name)
        withheld.update(self.ends.get(str(record.get("id")), ()))
        withheld |= self.never
        withheld &= record.keys()
        for name in withheld:
            if not isinstance(out[name], list):
                out[name] = None
        if withheld:
            out[WITHHELD] = sorted(withheld)
        return out
