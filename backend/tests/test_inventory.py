"""Ansible inventory and ssh_config derived from a label (#240)."""

import shutil
import subprocess
from uuid import UUID

import pytest
import yaml
from sqlmodel import Session

from dependencies import engine
from models import Host
from tests.conftest import login, register


def _setup(api):
    site = api.site("Site A")
    lan = api.network(site["id"], "10.20.0.0/24")
    r = api.c.post("/api/overlays", json={"name": "mesh", "provider": "p", "subnet": "100.64.0.0/24"})
    assert r.status_code == 201, r.text
    mesh_net = {"id": r.json()["network_id"]}
    ssh = api._post("/api/labels", {"name": "ssh"})
    mon = api._post("/api/labels", {"name": "monitoring"})
    cl = api._post("/api/clusters", {"name": "PVE Lab"})
    return site, lan, mesh_net, ssh, mon, cl


def test_ssh_config_lists_labelled_hosts_by_first_static_address(api):
    _, lan, mesh_net, ssh, _, _ = _setup(api)
    a = api.host("Srv 01", label_ids=[ssh["id"]])
    # The overlay address comes first in the host's order but never counts.
    api.interface(a["id"], "wt0", network_id=mesh_net["id"], ip="100.64.0.5")
    api.interface(a["id"], "eth0", network_id=lan["id"], ip="10.20.0.11")
    dhcp = api.host("laptop", label_ids=[ssh["id"]])
    api.interface(dhcp["id"], "wlan0", network_id=lan["id"], addressing="dhcp")
    api.interface(api.host("unlabelled")["id"], "eth0", network_id=lan["id"], ip="10.20.0.12")
    dotted = api.host("nas.lab", label_ids=[ssh["id"]])
    api.interface(dotted["id"], "eth0", network_id=lan["id"], ip="10.20.0.13")

    r = api.c.get("/api/inventory/ssh-config", params={"label": "ssh"})
    assert r.status_code == 200, r.text
    assert r.text == (
        '# ssh_config from IPMaze, label "ssh" · 1 host\n'
        '# skipped: "nas.lab" (not a usable name)\n'
        "\n"
        "Host srv-01\n"
        "    HostName 10.20.0.11\n"
    )


def test_unknown_label_is_404_and_label_is_required(api):
    assert api.c.get("/api/inventory/ssh-config", params={"label": "nope"}).status_code == 404
    assert api.c.get("/api/inventory/ansible", params={"label": "nope"}).status_code == 404
    assert api.c.get("/api/inventory/ansible").status_code == 422


def test_two_hosts_with_the_same_name_are_both_left_out(api):
    _, lan, _, ssh, _, _ = _setup(api)
    for name, ip in (("web 1", "10.20.0.21"), ("web_1", "10.20.0.22")):
        h = api.host(name, label_ids=[ssh["id"]])
        api.interface(h["id"], "eth0", network_id=lan["id"], ip=ip)
    text = api.c.get("/api/inventory/ssh-config", params={"label": "ssh"}).text
    assert "# skipped: web-1 (2 hosts give this name)" in text
    assert "Host " not in text


@pytest.mark.parametrize("char", ["\x8f", "\x01", "\x1b", "\x7f", "\ufffe", "\n"])
def test_an_unprintable_character_in_a_name_leaves_the_files_readable(api, char):
    """#638: the names go in `#` comments, and YAML refuses a control character there too."""
    site = api.site("Site A")
    lan = api.network(site["id"], "10.20.0.0/24")
    label = f"team{char}a"
    lb = api._post("/api/labels", {"name": label})
    good = api.host("srv-01", label_ids=[lb["id"]])
    api.interface(good["id"], "eth0", network_id=lan["id"], ip="10.20.0.51")
    dotted = api.host(f"nas{char}.lab", label_ids=[lb["id"]])
    api.interface(dotted["id"], "eth0", network_id=lan["id"], ip="10.20.0.52")

    r = api.c.get("/api/inventory/ansible", params={"label": label})
    assert r.status_code == 200, r.text
    assert yaml.safe_load(r.text)["all"]["hosts"] == {"srv-01": {"ansible_host": "10.20.0.51"}}
    ssh = api.c.get("/api/inventory/ssh-config", params={"label": label})
    assert ssh.status_code == 200, ssh.text
    for kind, text in (("Ansible inventory", r.text), ("ssh_config", ssh.text)):
        assert text.split("\n")[:2] == [
            f'# {kind} from IPMaze, label "team a" · 1 host',
            '# skipped: "nas .lab" (not a usable name)',
        ]


def test_ansible_groups(api):
    site, lan, _, ssh, mon, cl = _setup(api)
    h = api.host("pve-01", label_ids=[ssh["id"], mon["id"]], cluster_id=cl["id"], role="server")
    api.interface(h["id"], "eth0", network_id=lan["id"], ip="10.20.0.31")
    num = api.host("123", label_ids=[ssh["id"]], kind="virtual")
    api.interface(num["id"], "eth0", network_id=lan["id"], ip="10.20.0.32")

    r = api.c.get("/api/inventory/ansible", params={"label": "ssh"})
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/yaml")
    documented = api.c.get("/openapi.json").json()["paths"]["/api/inventory/ansible"]["get"]["responses"]["200"]
    assert list(documented["content"]) == ["application/yaml"]
    assert r.text == (
        '# Ansible inventory from IPMaze, label "ssh" · 2 hosts\n'
        "all:\n"
        "  hosts:\n"
        '    "123":\n'
        '      ansible_host: "10.20.0.32"\n'
        '    "pve-01":\n'
        '      ansible_host: "10.20.0.31"\n'
        "  children:\n"
        "    cluster_pve_lab:\n"
        "      hosts:\n"
        '        "pve-01":\n'
        "    label_monitoring:\n"
        "      hosts:\n"
        '        "pve-01":\n'
        "    physical:\n"
        "      hosts:\n"
        '        "pve-01":\n'
        "    role_server:\n"
        "      hosts:\n"
        '        "pve-01":\n'
        "    site_site_a:\n"
        "      hosts:\n"
        '        "123":\n'
        '        "pve-01":\n'
        "    virtual:\n"
        "      hosts:\n"
        '        "123":\n'
    )


def test_groups_folding_to_one_name_are_dropped(api):
    _, lan, _, ssh, _, _ = _setup(api)
    for i, name in enumerate(("Team A", "team-a")):
        lb = api._post("/api/labels", {"name": name})
        h = api.host(f"h{i}", label_ids=[ssh["id"], lb["id"]])
        api.interface(h["id"], "eth0", network_id=lan["id"], ip=f"10.20.0.4{i}")
    text = api.c.get("/api/inventory/ansible", params={"label": "ssh"}).text
    assert "# skipped: group label_team_a (2 names fold to it)" in text
    assert "label_team_a:" not in text


def test_inventory_is_scoped(api, make_client):
    _, lan, _, ssh, _, _ = _setup(api)
    h = api.host("srv", label_ids=[ssh["id"]])
    api.interface(h["id"], "eth0", network_id=lan["id"], ip="10.20.0.50")
    other = make_client()
    register(other, "mallory")
    login(other, "mallory")
    assert other.get("/api/inventory/ssh-config", params={"label": "ssh"}).status_code == 404


# ---- An interface on the gateway address (#554) ------------------------

@pytest.fixture
def on_gateway(api):
    """An interface whose network's gateway was then set onto its address."""
    net = api.network(api.site()["id"])
    host = api.host("fw1")
    iface = api.interface(host["id"], "lan", network_id=net["id"], ip="10.0.0.1")
    r = api.c.put(f"/api/networks/{net['id']}", json={"gateway": "10.0.0.1"})
    assert r.status_code == 200, r.text
    return {"net": net, "host": host, "iface": iface}


def test_an_interface_on_the_gateway_can_still_be_edited(api, on_gateway):
    i = on_gateway["iface"]
    r = api.c.put(f"/api/interfaces/{i['id']}", json={"name": "lan0"})
    assert r.status_code == 200, r.text
    # The editor sends the whole row back.
    r = api.c.put(f"/api/interfaces/{i['id']}", json={
        "name": "lan1", "host_id": on_gateway["host"]["id"], "network_id": on_gateway["net"]["id"],
        "ip": "10.0.0.1", "addressing": "static",
    })
    assert r.status_code == 200 and r.json()["name"] == "lan1", r.text


def test_an_interface_still_cannot_move_onto_the_gateway(api, on_gateway):
    other = api.interface(on_gateway["host"]["id"], "b", network_id=on_gateway["net"]["id"], ip="10.0.0.9")
    api.c.put(f"/api/interfaces/{on_gateway['iface']['id']}", json={"ip": "10.0.0.7"})
    r = api.c.put(f"/api/interfaces/{other['id']}", json={"ip": "10.0.0.1"})
    assert r.status_code == 422 and r.json()["code"] == "ip_is_gateway"


def test_a_dhcp_reservation_is_an_address_to_reach_a_host_by(api):
    """#607: it doesn't move, so it counts like a static one, in the host's
    own order."""
    _, lan, _, ssh, _, _ = _setup(api)
    a = api.host("ws-01", label_ids=[ssh["id"]])
    api.interface(a["id"], "wlan0", network_id=lan["id"], addressing="dhcp")
    api.interface(a["id"], "eth0", network_id=lan["id"], ip="10.20.0.21", addressing="reserved")
    api.interface(a["id"], "eth1", network_id=lan["id"], ip="10.20.0.22")
    r = api.c.get("/api/inventory/ssh-config", params={"label": "ssh"})
    assert r.status_code == 200, r.text
    assert r.text.endswith("Host ws-01\n    HostName 10.20.0.21\n")


def _ssh_config(api) -> str:
    r = api.c.get("/api/inventory/ssh-config", params={"label": "ssh"})
    assert r.status_code == 200, r.text
    return r.text


def test_a_hosts_ssh_options_follow_its_address(api):
    """#618: a host with none is written as before."""
    _, lan, _, ssh, _, _ = _setup(api)
    a = api.host("srv-01", label_ids=[ssh["id"]], ssh_options="User pi\nPort 2222\nProxyJump alice@bastion")
    api.interface(a["id"], "eth0", network_id=lan["id"], ip="10.20.0.11")
    b = api.host("srv-02", label_ids=[ssh["id"]])
    api.interface(b["id"], "eth0", network_id=lan["id"], ip="10.20.0.12")
    assert _ssh_config(api) == (
        '# ssh_config from IPMaze, label "ssh" · 2 hosts\n'
        "\n"
        "Host srv-01\n"
        "    HostName 10.20.0.11\n"
        "    User pi\n"
        "    Port 2222\n"
        "    ProxyJump alice@bastion\n"
        "\n"
        "Host srv-02\n"
        "    HostName 10.20.0.12\n"
    )


def test_a_line_that_is_not_allowed_never_reaches_the_file(api):
    """The row may have been changed outside the app (#618)."""
    _, lan, _, ssh, _, _ = _setup(api)
    a = api.host("srv-01", label_ids=[ssh["id"]], ssh_options="User pi")
    api.interface(a["id"], "eth0", network_id=lan["id"], ip="10.20.0.11")
    with Session(engine) as s:
        row = s.get(Host, UUID(a["id"]))
        row.ssh_options = "User pi\nProxyCommand touch /tmp/x\nPort 2222\nHost *"
        s.add(row)
        s.commit()
    assert _ssh_config(api) == (
        '# ssh_config from IPMaze, label "ssh" · 1 host\n'
        "# skipped: srv-01 (an SSH option that is not allowed)\n"
        "\n"
        "Host srv-01\n"
        "    HostName 10.20.0.11\n"
        "    User pi\n"
        "    Port 2222\n"
    )


def test_the_ansible_inventory_has_no_ssh_options(api):
    _, lan, _, ssh, _, _ = _setup(api)
    a = api.host("srv-01", label_ids=[ssh["id"]])
    api.interface(a["id"], "eth0", network_id=lan["id"], ip="10.20.0.11")
    before = api.c.get("/api/inventory/ansible", params={"label": "ssh"}).text
    r = api.c.put(f"/api/hosts/{a['id']}", json={"ssh_options": "User pi\nPort 2222"})
    assert r.status_code == 200, r.text
    assert api.c.get("/api/inventory/ansible", params={"label": "ssh"}).text == before


@pytest.mark.skipif(shutil.which("ssh") is None, reason="ssh is not installed")
@pytest.mark.parametrize("user", ["pi", "alice@corp.example", r"CORP\alice"])
def test_ssh_reads_the_options_back(api, tmp_path, user):
    _, lan, _, ssh, _, _ = _setup(api)
    a = api.host("srv-01", label_ids=[ssh["id"]], ssh_options=(
        f"User {user}\nPort 2222\nIdentityFile /keys/id_a\nIdentityFile /keys/id_b\n"
        "IdentitiesOnly yes\nProxyJump alice@bastion:2200,jump-02"
    ))
    api.interface(a["id"], "eth0", network_id=lan["id"], ip="10.20.0.11")
    file = tmp_path / "ipmaze.conf"
    file.write_text(_ssh_config(api))
    out = subprocess.run(
        ["ssh", "-G", "-F", str(file), "srv-01"], check=True, capture_output=True, text=True, timeout=30,
    ).stdout.splitlines()
    for line in (
        "hostname 10.20.0.11", f"user {user}", "port 2222", "identityfile /keys/id_a",
        "identityfile /keys/id_b", "identitiesonly yes", "proxyjump alice@bastion:2200,jump-02",
    ):
        assert line in out
