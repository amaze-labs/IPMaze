"""Error codes: limited tokens (#688), and when and where a token works
(#741). See api_errors/__init__.py.

`limited_token_*` is what a limited token gets for a call it can't make, the
rest what a wrong choice of limits gets."""

ERRORS: dict[str, tuple[int | None, str]] = {
    "limited_token_route": (403, "This token is limited to part of the data and can't use this endpoint"),
    "limited_token_needs": (403, "This token is limited to part of the data and doesn't read: {needs}"),
    "limited_token_write": (403, "This token is limited to part of the data and doesn't write: {needs}"),
    "limited_token_empties": (422, "This token doesn't read {name}, so it can't take away what is recorded there"),
    "limited_token_own_alias": (422, "{name} is the alias this token is given instead of the name: leave it out to keep the name"),
    "token_limits_browser_only": (403, "What a token reads and writes is chosen from a browser session, not with an API token"),
    "token_limits_read_only": (422, "This token only reads: its limits can't say what it writes, creates or deletes"),
    "token_limits_unknown": (422, "{name} is not something a token can be limited to"),
    "token_limits_alias": (422, "{name} can't be sent as an alias: only a name can, and only when it isn't shown"),
    "token_limits_not_writable": (422, "{name} is worked out by IPMaze: no token writes it"),
    "token_limits_empty": (422, "Choose at least one kind of record the token reads or writes"),
    "token_expiry_past": (422, "A token's expiry must be a time still to come"),
    "token_expired_no_change": (409, "This token has expired and can't be changed: delete it and create a new one"),
    "token_workspaces_empty": (422, "Choose at least one workspace the token works in"),
    "token_workspace_not_member": (422, "You can only choose workspaces you are a member of"),
}
