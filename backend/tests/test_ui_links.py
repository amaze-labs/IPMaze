"""Custom sidebar links: `UI_NAV_LINKS` → `GET /api/ui/links`.

A self-hoster points the sidebar at whatever sits next to IPMaze (Grafana,
a wiki, the router). Format: `Label|href[|icon]` entries separated by `;`."""

from ui_links import parse_nav_links


def test_parse_label_href_and_optional_icon():
    assert parse_nav_links("Plan|/plan|credit-card; Grafana | https://grafana.lan ") == [
        {"label": "Plan", "href": "/plan", "icon": "credit-card"},
        {"label": "Grafana", "href": "https://grafana.lan", "icon": None},
    ]


def test_parse_skips_malformed_entries_and_unsafe_hrefs():
    raw = (
        "nolabel;"                     # no separator
        "|/x;"                         # empty label
        "Empty|;"                      # empty href
        "Bad|javascript:alert(1);"     # only / and http(s) allowed
        "Rel|relative/path;"           # must be absolute
        "Icon|/i|Credit Card!;"        # icon not [a-z0-9-] → dropped, link kept
        "Ok|/ok"
    )
    assert parse_nav_links(raw) == [
        {"label": "Icon", "href": "/i", "icon": None},
        {"label": "Ok", "href": "/ok", "icon": None},
    ]


def test_parse_empty_and_none():
    assert parse_nav_links("") == []
    assert parse_nav_links(None) == []
    assert parse_nav_links(" ; ; ") == []


def test_parse_caps_label_length_and_count():
    long_label = "x" * 100
    links = parse_nav_links(";".join(f"{long_label}|/l{i}" for i in range(30)))
    assert len(links) == 20
    assert all(len(l["label"]) == 40 for l in links)


def test_endpoint_requires_auth(client, monkeypatch):
    monkeypatch.setenv("UI_NAV_LINKS", "Plan|/plan")
    assert client.get("/api/ui/links").status_code == 401


def test_endpoint_returns_configured_links(user_client, monkeypatch):
    monkeypatch.setenv("UI_NAV_LINKS", "Plan|/plan|credit-card")
    r = user_client.get("/api/ui/links")
    assert r.status_code == 200
    assert r.json() == {"links": [{"label": "Plan", "href": "/plan", "icon": "credit-card"}]}


def test_endpoint_is_empty_by_default(user_client, monkeypatch):
    monkeypatch.delenv("UI_NAV_LINKS", raising=False)
    assert user_client.get("/api/ui/links").json() == {"links": []}
