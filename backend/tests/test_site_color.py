"""A colour per site (#247): a closed set, stored, assigned when omitted."""

from collections import Counter

from models import SITE_COLORS, next_site_color
from tests.conftest import login, register


def test_next_site_color_is_the_least_used():
    assert next_site_color([]) == "blue"
    assert next_site_color(["blue"]) == "yellow"
    assert next_site_color(list(SITE_COLORS)) == "blue"
    assert next_site_color(["blue", "blue", "yellow"]) == "red"
    # Counts too: an import keeps a tally, not every colour so far (#570).
    tally = Counter({c: 2 for c in SITE_COLORS} | {"yellow": 1})
    assert next_site_color(tally) == "yellow"


def test_new_sites_get_distinct_colours_and_can_pick_one(api):
    a, b = api.site("Site A"), api.site("Site B")
    assert (a["color"], b["color"]) == ("blue", "yellow")
    c = api.site("Site C", color="lime")
    assert c["color"] == "lime"
    assert api.site("Site D")["color"] == "red"


def test_update_and_validation(api):
    s = api.site("Site A")
    assert api.c.put(f"/api/sites/{s['id']}", json={"color": "stone"}).json()["color"] == "stone"
    # null leaves it: a site always has a colour.
    assert api.c.put(f"/api/sites/{s['id']}", json={"color": None}).json()["color"] == "stone"
    assert api.c.put(f"/api/sites/{s['id']}", json={"color": "purple"}).status_code == 422
    assert api.c.post("/api/sites", json={"name": "x", "latitude": 1, "longitude": 1, "color": "pink"}).status_code == 422


def test_export_import_keeps_or_assigns_the_colour(api, make_client):
    api.site("Site A", color="slate")
    api.site("Site B")
    doc = api.c.get("/api/export").json()
    assert [s["color"] for s in doc["sites"]] == ["slate", "blue"]
    other = make_client()
    register(other, "carol")
    login(other, "carol")
    for s in doc["sites"]:
        s.pop("color")  # an older backup
    assert other.post("/api/import", json=doc).status_code == 200
    assert sorted(s["color"] for s in other.get("/api/sites").json()) == ["blue", "yellow"]
