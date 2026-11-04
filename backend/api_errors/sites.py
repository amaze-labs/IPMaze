"""Error codes: sites area (#332). See api_errors/__init__.py."""

ERRORS: dict[str, tuple[int | None, str]] = {
    # ---- routers/sites.py -------------------------------------------------
    "site_look_conflict": (
        422,
        "A site shows either an emoji or a photo: send icon_emoji or image_base64, not both",
    ),
    "public_ip_invalid": (422, "Must be a valid IPv4 address"),
    # ---- routers/site_vpns.py (and overlays.py) ---------------------------
    "site_ref_not_found": (404, "Site {site_id} not found"),
}
