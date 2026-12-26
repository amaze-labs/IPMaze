"""The version is shown, or hidden everywhere at once (#682)."""

import pytest


def _shown(client):
    metrics = client.get("/api/metrics")
    assert metrics.status_code == 200
    line = next(x for x in metrics.text.splitlines() if x.startswith("ipmaze_info{"))
    return client.get("/api/version").json()["version"], line.split('version="')[1].split('"')[0]


@pytest.mark.parametrize("switch", [None, "true", "TRUE"])
def test_the_version_of_the_image_is_shown(user_client, monkeypatch, switch):
    monkeypatch.setenv("APP_VERSION", " 1.2.3 ")
    if switch is None:
        monkeypatch.delenv("SHOW_VERSION", raising=False)
    else:
        monkeypatch.setenv("SHOW_VERSION", switch)
    assert _shown(user_client) == ("1.2.3", "1.2.3")


def test_hidden_it_is_nowhere(user_client, monkeypatch):
    monkeypatch.setenv("APP_VERSION", "1.2.3")
    monkeypatch.setenv("SHOW_VERSION", "false")
    assert _shown(user_client) == (None, "")


def test_a_development_run_has_none(user_client, monkeypatch):
    monkeypatch.delenv("APP_VERSION", raising=False)
    assert _shown(user_client) == (None, "")
