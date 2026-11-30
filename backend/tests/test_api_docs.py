"""/docs and /redoc render under a Content-Security-Policy (#456): pinned
versions with Subresource Integrity, no inline script, the CDN allowed on
these two pages only."""

import re

import api_docs


def _csp(r):
    return r.headers["content-security-policy"]


def test_the_pages_load_pinned_files_with_their_hashes(client):
    for path, assets in (
        ("/docs", (api_docs.SWAGGER_UI_JS, api_docs.SWAGGER_UI_CSS)),
        ("/redoc", (api_docs.REDOC_JS,)),
    ):
        r = client.get(path)
        assert r.status_code == 200, path
        for url, sri in assets:
            assert "@" in url and "@5\\b" not in url
            assert f'"{url}" integrity="{sri}" crossorigin="anonymous"' in r.text, (path, url)
        # Every script is a file: nothing inline for the policy to refuse.
        assert not re.search(r"<script>(?!</script>)", r.text), path
        assert "https://cdn.jsdelivr.net" in _csp(r) and "'unsafe-eval'" not in _csp(r)


def test_swagger_starts_from_a_file_the_app_serves(client):
    r = client.get("/docs/init.js")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/javascript")
    assert '"/openapi.json"' in r.text


def test_the_web_app_keeps_its_own_policy(client):
    r = client.get("/api/version")
    assert "cdn.jsdelivr.net" not in r.headers.get("content-security-policy", "")
