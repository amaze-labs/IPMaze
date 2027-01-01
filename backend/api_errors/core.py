"""Error codes shared by every area (#332): the generic handlers, the auth and
scope dependencies, rate limiting, and one "not found" per resource (what
`scoped_get` raises). Area-specific codes live in the area's module."""

ERRORS: dict[str, tuple[int | None, str]] = {
    # ---- generic ----------------------------------------------------------
    "integrity_violation": (409, "Database integrity violation (likely a duplicate or missing reference)."),
    # A value the database can't store as it is — PostgreSQL refuses a NUL
    # character in text, a string over its column (#459). SQLite stores both.
    "value_not_storable": (422, "A value can't be stored: remove control characters (such as NUL) and keep text within its length."),
    "internal_error": (500, "Internal server error"),
    # SQLite's one writer is busy longer than the lock wait (#446).
    "database_busy": (503, "The database is busy with another write. Try again in a moment."),
    # Another request deleted the row while this one was saving it (#589).
    "deleted_meanwhile": (404, "This was deleted while it was being saved. Reload and try again."),
    # A validator's text passed through as is (a message with no code yet).
    "invalid_value": (422, "{message}"),
    "rate_limited": (429, "Too many requests. Try again later."),
    "path_not_found": (404, "Not Found"),
    # The router's own answers, in the API's error shape (#419).
    "method_not_allowed": (405, "Method Not Allowed"),
    "request_body_unreadable": (400, "There was an error parsing the body"),
    "request_body_too_large": (413, "Request body too large"),
    "spa_bundle_missing": (500, "SPA bundle missing"),
    # ---- authentication (dependencies.py) ---------------------------------
    "not_authenticated": (401, "Not authenticated"),
    "invalid_token": (401, "Invalid token"),
    "session_revoked": (401, "Session revoked"),
    "jwt_bearer_refused": (
        401,
        "JWT bearer tokens are not accepted. Use the session cookie or a static ipmz_ API token.",
    ),
    # The session cookie's name sent twice (#417): one copy is someone
    # else's (a parent-domain cookie) and nothing says which.
    "session_cookie_ambiguous": (401, "Two session cookies were sent; sign in again"),
    "read_only_token": (403, "This API token is read-only"),
    "token_expired": (401, "This token has expired: create a new one"),
    "token_workspace_not_allowed": (403, "This token is kept to some workspaces, and this isn't one of them"),
    # The workspace requires MFA (#414): this account hasn't turned it on, and
    # no passkey opened this session.
    "workspace_mfa_required": (
        403,
        "This workspace requires two factors: sign in with a passkey, or turn on two-factor authentication in Settings.",
    ),
    # Its deletion has begun (#681); 403 and not 401, which means signed out.
    "account_suspended": (403, "This account is waiting to be deleted. Cancel the deletion in the app to use it again."),
    # A cookie-session request a page of another origin may have started (#412).
    "csrf_rejected": (403, "Cross-site request refused. Reload IPMaze and try again."),
    "password_policy": (400, "Password does not meet the required policy"),
    "password_too_short": (400, "Password must be at least {min_length} characters long"),
    "password_breached": (
        400,
        "This password has appeared in a known data breach. Choose a different one.",
    ),
    # ---- browser-session-only routes (require_browser_session) ------------
    "workspace_admin_browser_only": (
        403,
        "Workspace administration requires a browser session, not an API token",
    ),
    "invitation_browser_only": (403, "Accepting an invitation requires a browser session, not an API token"),
    "mfa_browser_only": (403, "Two-factor settings require a browser session, not an API token"),
    "passkey_browser_only": (403, "Passkeys are managed from a browser session, not with an API token"),
    "account_identity_browser_only": (
        403,
        "Changing the email or username requires a browser session, not an API token",
    ),
    "account_delete_browser_only": (403, "Deleting the account requires a browser session, not an API token"),
    "api_tokens_browser_only": (403, "API tokens are managed from a browser session, not with an API token"),
    "account_sign_in_browser_only": (
        403,
        "Changing the password or signing out everywhere requires a browser session, not an API token",
    ),
    # ---- scope (X-Tenant-ID, roles) ---------------------------------------
    "invalid_tenant_header": (400, "X-Tenant-ID must be a valid UUID"),
    "not_a_member": (403, "You are not a member of this tenant"),
    "read_only_role": (403, "Your role in this tenant is read-only"),
    # All its admins are suspended, and it goes with the last of them (#681).
    "workspace_closing": (
        403,
        "This workspace is read-only: it is about to be deleted with the accounts of its admins",
    ),
    "admin_required": (403, "This action requires the tenant admin role"),
    # ---- not found (scoped_get and friends) -------------------------------
    # /api/search/choices: a purpose that is about a record, and none was named.
    "choice_context_missing": (422, "Say which record the choice is for"),
    "access_point_not_found": (404, "Access point not found"),
    "appliance_not_found": (404, "Appliance not found"),
    "bond_not_found": (404, "Bond not found"),
    "cluster_not_found": (404, "Cluster not found"),
    "host_not_found": (404, "Host not found"),
    "interface_not_found": (404, "Interface not found"),
    "label_not_found": (404, "Label not found"),
    "management_network_not_found": (404, "Management network not found"),
    "member_not_found": (404, "Member not found"),
    "network_not_found": (404, "Network not found"),
    "overlay_not_found": (404, "Overlay not found"),
    "page_not_found": (404, "Page not found"),
    "peer_bond_not_found": (404, "Peer bond not found"),
    "reservation_not_found": (404, "Reservation not found"),
    "route_not_found": (404, "Route not found"),
    "site_not_found": (404, "Site not found"),
    "vip_not_found": (404, "VIP not found"),
    "site_vpn_not_found": (404, "VPN not found"),
    "wifi_not_found": (404, "Wi-Fi not found"),
}
