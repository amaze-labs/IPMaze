"""The web app's files go out gzipped to a browser that accepts it, the API
never does (#469)."""

from fastapi import FastAPI
from fastapi.responses import PlainTextResponse
from fastapi.testclient import TestClient

from main import SpaGzipMiddleware

BIG = "const x = 1;\n" * 2000


def _client():
    inner = FastAPI()

    @inner.get("/assets/index.js")
    def asset():
        return PlainTextResponse(BIG, media_type="text/javascript")

    @inner.get("/api/big")
    def api():
        return PlainTextResponse(BIG)

    @inner.get("/tiny.txt")
    def tiny():
        return PlainTextResponse("ok")

    inner.add_middleware(SpaGzipMiddleware)
    return TestClient(inner)


def test_an_asset_is_gzipped_for_a_browser_that_accepts_it():
    c = _client()
    r = c.get("/assets/index.js", headers={"Accept-Encoding": "gzip, br"})
    assert r.headers.get("content-encoding") == "gzip"
    assert r.text == BIG                               # httpx inflates it
    assert int(r.headers["content-length"]) < len(BIG) // 5
    r = c.get("/assets/index.js", headers={"Accept-Encoding": "identity"})
    assert "content-encoding" not in r.headers


def test_the_api_and_tiny_files_are_never_compressed():
    c = _client()
    for path in ("/api/big", "/tiny.txt"):
        r = c.get(path, headers={"Accept-Encoding": "gzip"})
        assert "content-encoding" not in r.headers, path


def test_the_real_api_answers_uncompressed(client):
    r = client.get("/api/version", headers={"Accept-Encoding": "gzip"})
    assert "content-encoding" not in r.headers
