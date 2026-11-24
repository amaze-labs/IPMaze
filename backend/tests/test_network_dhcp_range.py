"""A network's DHCP range and gateway must sit inside its subnet (#424).

An address of the other IP version can't be ordered against one of the
subnet's (`ipaddress` raises TypeError, not ValueError), so the range is
checked for containment BEFORE its order — otherwise it escapes as a 500.
"""

import pytest

V6 = "::28b2:5882:bdde:0"


def _code(r):
    """The error code of a 422: the route's own body carries `code`, a
    model validator's lands in pydantic's list as the entry's `type`."""
    body = r.json()
    return body.get("code") or body["detail"][0]["type"]


@pytest.mark.parametrize("start,end", [(V6, "10.0.0.200"), ("10.0.0.100", V6), (V6, "::ffff")])
def test_create_refuses_a_range_of_the_other_version(api, start, end):
    site = api.site()
    r = api.c.post("/api/networks", json={
        "name": "lan", "subnet": "10.0.0.0/24", "site_id": site["id"],
        "dhcp_start": start, "dhcp_end": end,
    })
    assert r.status_code == 422, r.text
    assert _code(r) == "dhcp_range_outside_subnet"


@pytest.mark.parametrize("patch", [
    {"dhcp_start": V6},
    {"dhcp_end": V6},
    {"dhcp_start": V6, "dhcp_end": "::ffff"},
])
def test_update_refuses_a_range_of_the_other_version(api, patch):
    site = api.site()
    n = api.network(site["id"], dhcp_start="10.0.0.100", dhcp_end="10.0.0.200")
    r = api.c.put(f"/api/networks/{n['id']}", json=patch)
    assert r.status_code == 422, r.text
    assert _code(r) == "dhcp_range_outside_subnet"


def test_a_gateway_of_the_other_version_is_outside(api):
    site = api.site()
    n = api.network(site["id"])
    r = api.c.put(f"/api/networks/{n['id']}", json={"gateway": V6})
    assert r.status_code == 422, r.text
    assert _code(r) == "gateway_outside_subnet"


def test_a_reversed_range_is_still_reversed(api):
    site = api.site()
    n = api.network(site["id"])
    r = api.c.put(f"/api/networks/{n['id']}", json={"dhcp_start": "10.0.0.200", "dhcp_end": "10.0.0.100"})
    assert r.status_code == 422, r.text
    assert _code(r) == "dhcp_range_reversed"
