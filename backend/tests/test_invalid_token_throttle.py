"""Unknown bearer tokens share one budget per IP (#308): an `ipmzt_` probe is
throttled like an `ipmz_` one, and the two prefixes count together."""

import pytest


@pytest.fixture
def limiter(monkeypatch):
    import rate_limit

    monkeypatch.setattr(rate_limit, "RATE_LIMIT_ENABLED", True)
    fresh = rate_limit.RateLimiter(capacity=3, window_seconds=60.0)
    monkeypatch.setattr(rate_limit, "invalid_token_limiter", fresh)
    return fresh


def _get(make_client, token):
    c = make_client()
    c.headers["Authorization"] = f"Bearer {token}"
    return c.get("/api/sites").status_code


@pytest.mark.parametrize("prefix", ["ipmzt_", "ipmz_"])
def test_an_unknown_token_is_throttled(make_client, limiter, prefix):
    codes = [_get(make_client, f"{prefix}nope{i}") for i in range(4)]
    assert codes == [401, 401, 401, 429]


def test_both_prefixes_share_the_budget(make_client, limiter):
    codes = [_get(make_client, t) for t in ("ipmzt_a", "ipmz_b", "ipmzt_c", "ipmz_d")]
    assert codes == [401, 401, 401, 429]
