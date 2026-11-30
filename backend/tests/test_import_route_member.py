"""An imported route's router is a member of the route's own overlay (#460),
the rule the API applies (`route_member_not_in_overlay`). The importer only
checked that the member existed: a route naming another overlay's member
was stored, then every read of the site overview answered 500."""

import copy
import json
import pathlib

DEMO = json.loads(
    (pathlib.Path(__file__).resolve().parents[2] / "docs" / "demo-workspace.json").read_text()
)


def _route_naming_another_overlays_member() -> dict:
    doc = copy.deepcopy(DEMO)
    route = doc["overlay_routes"][0]
    other = next(m for m in doc["overlay_members"] if m["overlay_ref"] != route["overlay_ref"])
    route["router_member_ref"] = other["_ref"]
    return doc


def test_a_route_naming_another_overlays_member_is_refused(user_client):
    r = user_client.post("/api/import", json=_route_naming_another_overlays_member())
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "import_route_member_other_overlay"
    assert r.json()["params"]["row"]["kind"] == "overlay_route"
    # Nothing was written, and the reads still answer.
    assert user_client.get("/api/sites").json() == []
    assert user_client.get("/api/sites/overview").status_code == 200


def test_the_demo_still_imports_and_reads(user_client):
    r = user_client.post("/api/import", json=DEMO)
    assert r.status_code == 200, r.text
    assert user_client.get("/api/sites/overview").status_code == 200


def test_a_stored_route_naming_another_overlays_member_doesnt_break_the_reads(user_client):
    """A row from before the rule (or written around it): skipped, not a 500."""
    from sqlmodel import Session, select

    from dependencies import engine
    from models import OverlayMember, OverlayRoute

    assert user_client.post("/api/import", json=DEMO).status_code == 200
    with Session(engine) as s:
        route = s.exec(select(OverlayRoute)).first()
        other = s.exec(
            select(OverlayMember).where(OverlayMember.overlay_id != route.overlay_id)
        ).first()
        route.router_member_id = other.id
        overlay_id = route.overlay_id
        s.add(route)
        s.commit()
    for path in ("/api/sites/overview", f"/api/overlays/{overlay_id}/sites", "/api/topology"):
        assert user_client.get(path).status_code == 200, path
