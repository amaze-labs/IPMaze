"""Error codes: tenants area (#332). See api_errors/__init__.py."""

ERRORS: dict[str, tuple[int | None, str]] = {
    # ---- routers/tenants.py -----------------------------------------------
    # Resource not-found shared with workspace.py.
    "tenant_not_found": (404, "Tenant not found"),
    "email_ambiguous": (409, "Multiple accounts share this email; use the username."),
    "already_a_member": (409, "User is already a member of this tenant"),
    "last_admin": (409, "A tenant must keep at least one admin"),
    "tenant_token_not_found": (404, "Token not found"),
    # ---- routers/workspace.py ---------------------------------------------
    "personal_workspace_not_empty_convert": (409, "Empty your personal workspace before converting"),
    "tenant_duplicate_subnets": (
        409,
        "This tenant has duplicate subnets that can't be merged into your personal workspace. "
        "Resolve them first: {subnets}",
    ),
}
