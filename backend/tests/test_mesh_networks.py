"""Mesh networks (#343): a network's kind, and an overlay route's name."""

from __future__ import annotations

from uuid import uuid4

import pytest
from pydantic import ValidationError

from models import NetworkCreate, OverlayRouteBase


def _codes(exc: ValidationError) -> list[str]:
    return [e["type"] for e in exc.errors()]


def test_kind_defaults_to_site():
    assert NetworkCreate(name="lan", subnet="10.20.0.0/24", site_id=uuid4()).kind == "site"


def test_unknown_kind_is_rejected():
    with pytest.raises(ValidationError) as exc:
        NetworkCreate(subnet="10.20.0.0/24", site_id=uuid4(), kind="vpn")
    assert _codes(exc.value) == ["network_kind_invalid"]


def test_site_network_needs_a_site():
    with pytest.raises(ValidationError) as exc:
        NetworkCreate(name="lan", subnet="10.20.0.0/24")
    assert _codes(exc.value) == ["site_network_needs_site"]


def test_mesh_network_without_site_is_accepted():
    net = NetworkCreate(subnet="100.64.0.0/10", kind="mesh")
    assert net.kind == "mesh" and net.site_id is None


@pytest.mark.parametrize(
    "fields",
    [
        {"site_id": uuid4()},
        {"gateway": "100.64.0.1"},
        {"dhcp_start": "100.64.0.10", "dhcp_end": "100.64.0.20"},
        {"dhcp_dns": ["1.1.1.1"]},
        {"vlan": 10},
        {"wifi_id": uuid4()},
    ],
)
def test_mesh_network_has_no_site_gateway_dhcp_vlan_wifi(fields):
    with pytest.raises(ValidationError) as exc:
        NetworkCreate(subnet="100.64.0.0/10", kind="mesh", **fields)
    assert _codes(exc.value) == ["mesh_network_fields"]


def test_route_name_is_optional():
    assert OverlayRouteBase(subnet="10.20.0.0/24").name is None
    assert OverlayRouteBase(subnet="10.20.0.0/24", name="k3s api").name == "k3s api"
