"""Error codes: limited read tokens (#688). See api_errors/__init__.py.

`limited_token_*` is what a limited token gets for a call it can't make, the
rest what a wrong choice of limits gets."""

ERRORS: dict[str, tuple[int | None, str]] = {
    "limited_token_route": (403, "This token is limited to part of the data and can't use this endpoint"),
    "limited_token_needs": (403, "This token is limited to part of the data and doesn't read: {needs}"),
    "token_limits_browser_only": (403, "What a token reads is chosen from a browser session, not with an API token"),
    "token_limits_read_only": (422, "Only a token that can't write can be limited to part of the data"),
    "token_limits_raise": (422, "What a token reads can only be reduced: create a new token instead"),
    "token_limits_unknown": (422, "{name} is not something a token can be limited to"),
    "token_limits_alias": (422, "{name} can't be sent as an alias: only a name can, and only when it isn't shown"),
    "token_limits_empty": (422, "Choose at least one kind of record the token reads"),
}
