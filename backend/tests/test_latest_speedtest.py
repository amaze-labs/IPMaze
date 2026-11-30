"""`latest_speedtest` on the site reads is ONE row per site picked by the
database (#467). It used to load every report of the listed sites and keep
the first per site in Python: with 30 days of reports, or a token posting in
a loop, every GET /api/sites and metrics scrape read them all."""

from datetime import datetime, timedelta, timezone
from uuid import UUID

from sqlalchemy import event
from sqlmodel import Session

from dependencies import engine
from models import SiteSpeedtest
from tests.conftest import Api

T0 = datetime(2026, 11, 1, 12, 0, tzinfo=timezone.utc)


def _reports(site: dict, user_id: str, downloads: list[float]) -> None:
    with Session(engine) as s:
        for i, mbps in enumerate(downloads):
            s.add(SiteSpeedtest(
                site_id=UUID(site["id"]), user_id=UUID(user_id),
                download_mbps=mbps, upload_mbps=10.0,
                measured_at=T0 + timedelta(minutes=5 * i),
            ))
        s.commit()


def test_each_site_shows_its_own_latest_report(user_client):
    api = Api(user_client)
    me = user_client.get("/api/users/me").json()["id"]
    a, b, c = api.site("site-a"), api.site("site-b"), api.site("site-c")
    _reports(a, me, [100.0, 200.0, 300.0])
    _reports(b, me, [900.0, 800.0])
    sites = {s["name"]: s for s in user_client.get("/api/sites").json()}
    assert sites["site-a"]["latest_speedtest"]["download_mbps"] == 300.0
    assert sites["site-b"]["latest_speedtest"]["download_mbps"] == 800.0
    assert sites["site-c"]["latest_speedtest"] is None
    one = user_client.get(f"/api/sites/{a['id']}").json()
    assert one["latest_speedtest"]["download_mbps"] == 300.0


def test_the_list_reads_one_report_per_site(user_client):
    api = Api(user_client)
    me = user_client.get("/api/users/me").json()["id"]
    site = api.site("site-a")
    _reports(site, me, [float(i) for i in range(500)])

    rows_seen = []

    def after(conn, cursor, statement, parameters, context, executemany):
        if "FROM site_speedtest" in statement and cursor.description:
            rows_seen.append(statement)

    event.listen(engine, "after_cursor_execute", after)
    try:
        r = user_client.get("/api/sites")
    finally:
        event.remove(engine, "after_cursor_execute", after)
    assert r.json()[0]["latest_speedtest"]["download_mbps"] == 499.0
    # The query itself picks the latest: grouped by site, never the history.
    assert rows_seen and all("max(" in q.lower() for q in rows_seen), rows_seen
