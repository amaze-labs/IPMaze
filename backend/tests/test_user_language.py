"""The account's UI language (#330): a closed set, NULL = the browser's."""


def _me(api) -> dict:
    return api.c.get("/api/users/me").json()


def _put(api, **body):
    return api.c.put(f"/api/users/{_me(api)['id']}", json=body)


def test_null_by_default_set_and_cleared(api):
    assert _me(api)["language"] is None
    assert _put(api, language="de").status_code == 200
    assert _me(api)["language"] == "de"
    # Another field leaves it alone; an explicit null goes back to the browser.
    assert _put(api, full_name="Alice").status_code == 200
    assert _me(api)["language"] == "de"
    assert _put(api, language=None).status_code == 200
    assert _me(api)["language"] is None


def test_unknown_language_is_refused(api):
    r = _put(api, language="xx")
    assert r.status_code == 422
    assert _me(api)["language"] is None


def test_a_language_with_a_script_in_its_code(api):
    assert _put(api, language="zh-Hans").status_code == 200
    assert _me(api)["language"] == "zh-Hans"
