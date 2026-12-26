"""Cuts `docs/demo-workspace-small.json` out of `docs/demo-workspace.json`
(#683): one site of it, small enough for the free plan of the hosted IPMaze.

    cd backend && uv run python -m tests.small_demo

Run it whenever the demo changes; `test_demo_workspace.py` fails until then.
A row added to the demo at the site kept here comes along by itself. If that
goes over the plan, drop one that shows nothing the others don't.
"""

from __future__ import annotations

import json
import pathlib

import page_links

DOCS = pathlib.Path(__file__).resolve().parents[2] / "docs"
FULL = DOCS / "demo-workspace.json"
SMALL = DOCS / "demo-workspace-small.json"

SITE = "Home lab"

# Rows of that site left out: more of the same.
DROP_HOSTS = set("""
    k8s-w-04 k8s-w-05 k8s-w-06 k8s-w-07 k8s-w-08 k8s-w-09 k8s-w-10 k8s-w-11 k8s-w-12
    postgres-02 redis-01 loki alertmanager uptime-kuma unbound-02 traefik-01 traefik-02
    ci-runner-01 ci-runner-02 ci-runner-03 registry syncthing nginx-proxy wiki rss pihole
    ntp ldap vault keycloak mail-relay smb dev-01 dev-02 dev-03 sandbox win-build game-server
    lab-vm-02 lab-vm-03 lab-vm-04 lab-vm-05 minio-01 minio-02 minio-03 minio-04
    cam-drive cam-back cam-side cam-attic cam-shed sensor-kitchen sensor-garden doorbell
    blinds-living blinds-bed speaker-kitchen vacuum washer dryer ev-charger door-shed
    tablet phone-2 laptop-2 tv-bedroom e-reader
""".split())
DROP_APPLIANCES = {"ap-shed", "vsw-lab"}

# Descriptions that name what was left out: (list, name) -> what to say.
DESCRIPTIONS = {
    ("overlays", "mesh"): "Mesh VPN between two Proxmox nodes and the laptops",
}

# Rows of no site of their own: one goes when all that used it are gone.
USED_BY = {
    "clusters": ("hosts", "cluster_ref"),
    "wifis": ("networks", "wifi_refs"),
    "overlays": ("overlay_members", "overlay_ref"),
}

# The one list of refs whose order means something; an export sorts the rest.
ORDERED_REFS = {"member_refs"}


def _is_ref(key: str) -> bool:
    return key.endswith("_ref") and key != "_ref"


def _named(rows: list[dict], key: str, names: set[str]) -> set[str]:
    found = {r[key]: r["_ref"] for r in rows if r[key] in names}
    if missing := names - found.keys():
        raise SystemExit(f"not in the demo: {', '.join(sorted(missing))}")
    return set(found.values())


def _hosts_elsewhere(doc: dict, sites: set[str]) -> set[str]:
    """The hosts with an address, private or public, at one of `sites`."""
    nets = {n["_ref"] for n in doc["networks"] if n["site_ref"] in sites}
    public = {p["interface_ref"] for p in doc["public_addresses"] if p["site_ref"] in sites}
    return {i["host_ref"] for i in doc["interfaces"] if i["network_ref"] in nets or i["_ref"] in public}


def _remove(rows: dict[str, list[dict]], gone: set[str]) -> None:
    """Removes the rows of `gone`, then whatever points at a removed one. A
    row that lists it among others only loses it from the list."""
    while gone:
        found: set[str] = set()
        for key, items in rows.items():
            kept = []
            for row in items:
                if row.get("_ref") in gone or any(_is_ref(k) and v in gone for k, v in row.items()):
                    found.add(row.get("_ref"))
                else:
                    kept.append(row)
            rows[key] = kept
        gone = found - gone - {None}
        _forget(rows, found)


def _forget(rows: dict[str, list[dict]], gone: set[str]) -> None:
    for items in rows.values():
        for row in items:
            for k, v in row.items():
                if k.endswith("_refs"):
                    row[k] = [ref for ref in v if ref not in gone]


def _renumber(value, new: dict[str, str]):
    """Refs count from 0 in an export, with no holes."""
    if isinstance(value, list):
        return [_renumber(v, new) for v in value]
    if not isinstance(value, dict):
        return value
    out = {}
    for k, v in value.items():
        if k == "_ref" or _is_ref(k):
            out[k] = v if v is None else new[v]
        elif k.endswith("_refs"):
            refs = [new[ref] for ref in v]
            out[k] = refs if k in ORDERED_REFS else sorted(refs)
        else:
            out[k] = _renumber(v, new)
    return out


def _page_body(body: str, new: dict[str, str]) -> str:
    def left_out(link: str) -> None:
        raise SystemExit(f"a page links {link}, which is left out: keep it")
    return page_links.to_ids(body, {kind: new for kind in page_links.PAGE_LINK_KINDS}, left_out)


def cut(doc: dict) -> dict:
    rows = {k: v for k, v in doc.items() if isinstance(v, list)}
    used = {k: {ref for r in rows[by] for ref in _as_list(r[field])} for k, (by, field) in USED_BY.items()}

    sites = {s["_ref"] for s in rows["sites"]} - _named(rows["sites"], "name", {SITE})
    _remove(rows, sites
            | _hosts_elsewhere(doc, sites)
            | _named(rows["hosts"], "hostname", DROP_HOSTS)
            | _named(rows["appliances"], "name", DROP_APPLIANCES))
    for key, (by, field) in USED_BY.items():
        still = {ref for r in rows[by] for ref in _as_list(r[field])}
        _remove(rows, used[key] - still)

    for (key, name), text in DESCRIPTIONS.items():
        (row,) = [r for r in rows[key] if r["name"] == name]
        row["description"] = text

    new = {}
    for items in rows.values():
        for n, ref in enumerate(r["_ref"] for r in items if "_ref" in r):
            new[ref] = f"{ref.rsplit('_', 1)[0]}_{n}"
    out = {k: _renumber(rows.get(k, v), new) for k, v in doc.items()}
    for page in out["pages"]:
        page["body"] = _page_body(page["body"], new)
    return out


def _as_list(value) -> list:
    return value if isinstance(value, list) else [value] if value else []


def render() -> str:
    doc = cut(json.loads(FULL.read_text()))
    return json.dumps(doc, indent=2, ensure_ascii=False) + "\n"


if __name__ == "__main__":
    SMALL.write_text(render())
    print(f"wrote {SMALL}")
