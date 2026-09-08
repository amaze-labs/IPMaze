"""Overlay model, CRUD, topology and transfer.

The overlay tables are provider-agnostic on purpose (spec D8): the tests
below use `netbird` / `wireguard` as *fixture data only*. Any test that
would only pass for a particular provider string is a bug in the design.
"""

import pytest
from pydantic import ValidationError

from models import OverlayBase, OverlayMemberBase, OverlayRouteBase


# ---------------------------------------------------------------------
# Model-level validation (no HTTP, no database)
# ---------------------------------------------------------------------

def test_overlay_topology_must_be_known():
    assert OverlayBase(name="m", provider="netbird", topology="mesh").topology == "mesh"
    assert OverlayBase(name="m", provider="ipsec", topology="hub_spoke").topology == "hub_spoke"
    with pytest.raises(ValidationError):
        OverlayBase(name="m", provider="netbird", topology="star")


def test_overlay_topology_defaults_to_mesh():
    assert OverlayBase(name="m", provider="wireguard").topology == "mesh"


def test_overlay_provider_is_free_form():
    """D8: a provider nobody has written an integration for is still valid."""
    o = OverlayBase(name="m", provider="something-nobody-planned-for")
    assert o.provider == "something-nobody-planned-for"


def test_overlay_subnet_is_normalised_when_present():
    assert OverlayBase(name="m", provider="p", subnet="100.64.0.5/10").subnet == "100.64.0.0/10"
    assert OverlayBase(name="m", provider="p").subnet is None
    with pytest.raises(ValidationError):
        OverlayBase(name="m", provider="p", subnet="not-a-cidr")


def test_member_kind_must_be_known_and_defaults_to_unknown():
    assert OverlayMemberBase(name="nas").kind == "unknown"
    assert OverlayMemberBase(name="nas", kind="server").kind == "server"
    assert OverlayMemberBase(name="phone", kind="user_device").kind == "user_device"
    with pytest.raises(ValidationError):
        OverlayMemberBase(name="phone", kind="handset")


def test_member_overlay_ip_is_normalised():
    assert OverlayMemberBase(name="nas", overlay_ip="100.64.0.1").overlay_ip == "100.64.0.1"
    with pytest.raises(ValidationError):
        OverlayMemberBase(name="nas", overlay_ip="999.1.1.1")


def test_route_subnet_is_normalised():
    r = OverlayRouteBase(subnet="10.10.5.7/16")
    assert r.subnet == "10.10.0.0/16"
    with pytest.raises(ValidationError):
        OverlayRouteBase(subnet="nonsense")


def test_route_metric_bounds():
    assert OverlayRouteBase(subnet="10.10.0.0/16").metric == 9999
    assert OverlayRouteBase(subnet="10.10.0.0/16", metric=1).metric == 1
    with pytest.raises(ValidationError):
        OverlayRouteBase(subnet="10.10.0.0/16", metric=0)
    with pytest.raises(ValidationError):
        OverlayRouteBase(subnet="10.10.0.0/16", metric=10000)
