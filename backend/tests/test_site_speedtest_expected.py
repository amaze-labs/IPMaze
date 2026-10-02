"""`speedtest_expected` is an opt-in alert (#190, field from #180): true =
"an agent should report here, warn me when it doesn't". It is false by
default (existing rows were reset by the #190 migration, whose
server_default is 0), PUT toggles it, export/import carries it (a backup
without it = false), and the agent report is never refused because of it —
data is shown whenever it exists."""


def _put(api, site_id, **body):
    return api.c.put(f"/api/sites/{site_id}", json=body)


def _site(api, site_id):
    r = api.c.get(f"/api/sites/{site_id}")
    assert r.status_code == 200, r.text
    return r.json()


def test_defaults_to_false(api):
    site = api.site()
    assert site["speedtest_expected"] is False
    assert _site(api, site["id"])["speedtest_expected"] is False
    listed = api.c.get("/api/sites").json()
    assert listed[0]["speedtest_expected"] is False


def test_create_with_true(api):
    site = api.site(speedtest_expected=True)
    assert site["speedtest_expected"] is True
    assert _site(api, site["id"])["speedtest_expected"] is True


def test_update_toggles_and_other_edits_leave_it_alone(api):
    site = api.site()
    r = _put(api, site["id"], speedtest_expected=True)
    assert r.status_code == 200, r.text
    assert r.json()["speedtest_expected"] is True

    r = _put(api, site["id"], name="Renamed")
    assert r.status_code == 200, r.text
    assert r.json()["speedtest_expected"] is True

    r = _put(api, site["id"], speedtest_expected=False)
    assert r.status_code == 200, r.text
    assert _site(api, site["id"])["speedtest_expected"] is False


def test_explicit_null_is_422(api):
    site = api.site(speedtest_expected=True)
    assert _put(api, site["id"], speedtest_expected=None).status_code == 422
    assert _site(api, site["id"])["speedtest_expected"] is True


def test_agent_report_is_accepted_with_the_flag_off(api):
    site = api.site(speedtest_expected=False)
    r = api.c.post(
        f"/api/sites/{site['id']}/agent/report",
        json={
            "download_mbps": 500.0, "upload_mbps": 100.0, "ping_ms": 8.0,
            "public_ip": "203.0.113.7",
        },
    )
    assert r.status_code == 200, r.text
    after = _site(api, site["id"])
    assert after["speedtest_expected"] is False
    assert after["latest_speedtest"]["download_mbps"] == 500.0
    assert after["current_public_ip"] == "203.0.113.7"
    history = api.c.get(f"/api/sites/{site['id']}/speedtests").json()
    assert len(history) == 1


def test_export_import_round_trip_keeps_the_flag(api, make_client):
    from tests.conftest import login, register

    api.site("Rack")
    api.site("Home", speedtest_expected=True)
    doc = api.c.get("/api/export").json()
    by_name = {s["name"]: s for s in doc["sites"]}
    assert by_name["Rack"]["speedtest_expected"] is False
    assert by_name["Home"]["speedtest_expected"] is True

    other = make_client()
    register(other, "carol")
    login(other, "carol")
    r = other.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    sites = {s["name"]: s for s in other.get("/api/sites").json()}
    assert sites["Rack"]["speedtest_expected"] is False
    assert sites["Home"]["speedtest_expected"] is True


def test_old_backup_without_the_field_imports_as_false(api):
    api.site("Rack", speedtest_expected=True)
    doc = api.c.get("/api/export").json()
    for s in doc["sites"]:
        del s["speedtest_expected"]
        s["name"] = "Restored"
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    sites = {s["name"]: s for s in api.c.get("/api/sites").json()}
    assert sites["Restored"]["speedtest_expected"] is False
