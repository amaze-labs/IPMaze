"""What somebody kept to some sites (#742) may call. One table: a route that
isn't in it, or a method, is a 403 before anything is read, so a new one is
closed until somebody decides (`tests/test_site_routes.py`, where what is
refused has its reason)."""

from __future__ import annotations

from fastapi import Request

from api_errors import api_error

ALLOWED: dict[str, str] = {f"/api/{path}": methods for path, methods in {
    "appliance-links": "GET",
    "appliances": "GET POST",
    "appliances/overview": "GET",
    "appliances/{appliance_id}": "GET PUT DELETE",
    "appliances/{appliance_id}/duplicate": "POST",
    "appliances/{appliance_id}/panel": "PUT",
    "appliances/{appliance_id}/ports": "GET POST",
    "appliances/{appliance_id}/ports-poe": "PUT",
    "appliances/{appliance_id}/ports-vlans": "PUT",
    "appliances/{appliance_id}/ports/{port_id}": "PUT DELETE",
    "appliances/{appliance_id}/ports/{port_id}/link": "POST DELETE",
    "appliances/{appliance_id}/ports/{port_id}/link/path": "PUT",
    "appliances/{appliance_id}/ports/{port_id}/uplink": "PUT DELETE",
    "bonds": "GET POST",
    "bonds/{bond_id}": "GET PUT DELETE",
    "bonds/{bond_id}/connect": "POST",
    "clusters": "GET POST",
    "clusters/{cluster_id}": "GET PUT DELETE",
    "counts": "GET",
    "host-links": "GET",
    "hosts": "GET POST",
    "hosts/overview": "GET",
    "hosts/{host_id}": "GET PUT DELETE",
    "hosts/{host_id}/interfaces/order": "PUT",
    "in-line-devices": "GET POST",
    "in-line-devices/overview": "GET",
    "in-line-devices/{device_id}": "GET PUT DELETE",
    "interface-bridges": "GET",
    "interfaces": "GET POST",
    "interfaces/{interface_id}": "GET PUT DELETE",
    "interfaces/{interface_id}/link": "POST DELETE",
    "interfaces/{interface_id}/link/path": "PUT",
    "interfaces/{interface_id}/uplink": "PUT DELETE",
    "interfaces/{vm_interface_id}/bridge": "POST",
    "interfaces/{vm_interface_id}/bridge/{bridge_interface_id}": "DELETE",
    "inventory/ansible": "GET",
    "inventory/ssh-config": "GET",
    "labels": "GET POST",
    "labels/{label_id}": "GET PUT DELETE",
    "metrics": "GET",
    "networks": "GET POST",
    "networks/usage": "GET",
    "networks/{network_id}": "GET PUT DELETE",
    "networks/{network_id}/addresses": "GET",
    "networks/{network_id}/next-ip": "GET",
    "networks/{network_id}/scan": "GET DELETE",
    "networks/{network_id}/scan-ignores": "POST",
    "networks/{network_id}/scan-ignores/{ignore_id}": "DELETE",
    "overlays": "GET POST",
    "overlays/{overlay_id}": "GET PUT DELETE",
    "overlays/{overlay_id}/members": "GET POST",
    "overlays/{overlay_id}/members/{member_id}": "PUT DELETE",
    "overlays/{overlay_id}/routes": "GET POST",
    "overlays/{overlay_id}/routes/{route_id}": "PUT DELETE",
    "overlays/{overlay_id}/sites": "GET",
    "overlays/{overlay_id}/sites/{site_id}": "PUT DELETE",
    "public-addresses": "GET POST",
    "public-addresses/{address_id}": "GET PUT DELETE",
    "reservations": "GET POST",
    "reservations/{reservation_id}": "PUT DELETE",
    "scans": "GET",
    "site-access": "GET",
    "site-vpns": "GET POST",
    "site-vpns/{vpn_id}": "GET PUT DELETE",
    "sites": "GET POST",
    "sites/overview": "GET",
    "sites/{site_id}": "GET PUT DELETE",
    "sites/{site_id}/agent/report": "POST",
    "sites/{site_id}/agent/scan": "POST",
    "sites/{site_id}/public-ip": "PUT",
    "sites/{site_id}/speedtests": "GET",
    "token-limits/preview": "POST",
    "topology": "GET",
    "vips": "GET POST",
    "vips/{vip_id}": "GET PUT DELETE",
    "wifi-vault": "GET",
    "wifis": "GET POST",
    "wifis/overview": "GET",
    "wifis/{wifi_id}": "GET PUT DELETE",
    # The workspace itself: its name, their own membership, leaving it.
    "tenants/{tenant_id}": "GET",
    "tenants/{tenant_id}/members": "GET",
    "tenants/{tenant_id}/members/{member_user_id}": "DELETE",
}.items()}


def check_site_route(request: Request) -> None:
    """403 for a call that somebody kept to some sites can't make."""
    path = getattr(request.scope.get("route"), "path_format", None)
    if request.method not in ALLOWED.get(path or "", "").split():
        raise api_error("site_access_route")
