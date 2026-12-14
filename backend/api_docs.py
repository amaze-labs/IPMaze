"""The interactive API documentation, /docs (Swagger UI) and /redoc (#456).

FastAPI's stock pages load the newest Swagger UI / ReDoc from a CDN and start
Swagger from an inline script. The app's Content-Security-Policy (`main.py`)
blocks all three, so both pages were blank. These pages:

- load ONE exact version of each from jsdelivr, with Subresource Integrity:
  a file changed on the CDN doesn't match its hash and the browser refuses
  to run it — the code that would run next to the session cookie is the
  code pinned here;
- start Swagger UI from `/docs/init.js`, served by the app, not inline;
- carry their own policy, which adds the CDN to the app's for these two pages
  only; the web app keeps its own.

Upgrading: change the version AND its hashes together (`openssl dgst -sha384
-binary <file> | base64`), keeping to a release at least 7 days old, like the
dependencies (#416).
"""

from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import HTMLResponse, Response

CDN = "https://cdn.jsdelivr.net"
SWAGGER_UI = f"{CDN}/npm/swagger-ui-dist@5.35.1"
SWAGGER_UI_JS = (
    f"{SWAGGER_UI}/swagger-ui-bundle.js",
    "sha384-J5eKRXKO1KzUTPkO0GRmGH2WEYUg6SSZlufilxvTwI6nmhLumjNWFMby3QQnyobZ",
)
SWAGGER_UI_CSS = (
    f"{SWAGGER_UI}/swagger-ui.css",
    "sha384-WlYgdmXYOOBWL5apwjDEZwN+U3HmXSSu5R6V5aGxEcf7z+KuRNwBhoxKVN1i3D5I",
)
REDOC_JS = (
    f"{CDN}/npm/redoc@2.5.4/bundles/redoc.standalone.js",
    "sha384-w447zOpYfw/1Tv/5AK9NfHTlQIqE3RVR6KY62jCyy9zNDgO64cMwGGP1Fj0zJVf5",
)

# The app's policy plus the CDN, for these pages only. Styles stay
# 'unsafe-inline': both libraries inject their own <style> at runtime.
DOCS_CSP = "; ".join(
    [
        "default-src 'self'",
        f"script-src 'self' {CDN}",
        f"style-src 'self' 'unsafe-inline' {CDN}",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
    ]
)

# What FastAPI's own page configures, minus the inline script.
_SWAGGER_INIT = """\
window.ui = SwaggerUIBundle({
  url: "/openapi.json",
  dom_id: "#swagger-ui",
  layout: "BaseLayout",
  deepLinking: true,
  showExtensions: true,
  showCommonExtensions: true,
  presets: [SwaggerUIBundle.presets.apis, SwaggerUIBundle.SwaggerUIStandalonePreset],
});
"""

_SWAGGER_PAGE = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>IPMaze API - Swagger UI</title>
<link rel="stylesheet" href="{SWAGGER_UI_CSS[0]}" integrity="{SWAGGER_UI_CSS[1]}" crossorigin="anonymous">
</head>
<body>
<div id="swagger-ui"></div>
<script src="{SWAGGER_UI_JS[0]}" integrity="{SWAGGER_UI_JS[1]}" crossorigin="anonymous"></script>
<script src="/docs/init.js"></script>
</body>
</html>
"""

_REDOC_PAGE = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>IPMaze API - ReDoc</title>
<style>body {{ margin: 0; padding: 0; }}</style>
</head>
<body>
<redoc spec-url="/openapi.json"></redoc>
<script src="{REDOC_JS[0]}" integrity="{REDOC_JS[1]}" crossorigin="anonymous"></script>
</body>
</html>
"""

_HEADERS = {"Content-Security-Policy": DOCS_CSP}

router = APIRouter(include_in_schema=False)


@router.get("/docs")
def swagger_ui_page() -> HTMLResponse:
    return HTMLResponse(_SWAGGER_PAGE, headers=_HEADERS)


@router.get("/docs/init.js")
def swagger_ui_init() -> Response:
    return Response(_SWAGGER_INIT, media_type="text/javascript", headers=_HEADERS)


@router.get("/redoc")
def redoc_page() -> HTMLResponse:
    return HTMLResponse(_REDOC_PAGE, headers=_HEADERS)
