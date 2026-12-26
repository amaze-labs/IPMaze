"""The version this instance says it runs."""

import os


def app_version() -> str:
    """`APP_VERSION`, baked into the image by its build. Empty when there is
    none (a development run) or the operator hides it (`SHOW_VERSION=false`):
    whatever shows or answers the version asks here, so it is hidden everywhere."""
    if os.getenv("SHOW_VERSION", "true").lower() != "true":
        return ""
    return os.getenv("APP_VERSION", "").strip()
