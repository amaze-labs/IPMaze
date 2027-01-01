"""Error codes: tenants area (#332). See api_errors/__init__.py."""

ERRORS: dict[str, tuple[int | None, str]] = {
    # ---- routers/tenants.py -----------------------------------------------
    # Resource not-found shared with workspace.py.
    "tenant_not_found": (404, "Tenant not found"),
    "email_ambiguous": (409, "Multiple accounts share this email; use the username."),
    "already_a_member": (409, "User is already a member of this tenant"),
    # ---- owners (#738) ----------------------------------------------------
    "owner_required": (403, "This action requires an owner of the tenant"),
    "last_owner": (409, "A tenant must keep at least one owner"),
    # Their account is going to be deleted, which is nobody else's business.
    "owner_unavailable": (
        409,
        "This person can't become an owner right now. Choose someone else.",
    ),
    # ---- an access with an end date (#742) --------------------------------
    "access_end_past": (422, "The end date has already passed: choose one still to come"),
    "access_end_not_for_admin": (422, "An admin's access has no end date: only a viewer or a manager can have one"),
    # ---- an access kept to some sites (#742) ------------------------------
    "site_access_empty": (422, "Choose at least one site"),
    "site_access_unknown": (422, "One of the chosen sites isn't in this tenant"),
    "site_access_not_for_admin": (422, "An admin sees every site: only a viewer or a manager can be kept to some"),
    "site_access_route": (403, "Your access is limited to some sites and doesn't include this"),
    "details_withheld": (
        409, "This was refused. The reason may name something you can't see, so only its code is shown: {reason}",
    ),
    "outside_your_sites": (403, "This would change something that isn't only at your sites"),
    "used_outside_your_sites": (409, "Something you can't see uses it"),
    "host_needs_your_site": (422, "Choose a network, so this host is at one of your sites"),
    # Its last interface there, a Wi-Fi's last network: it would vanish.
    "leaves_your_sites": (409, "After this {name} would no longer be at one of your sites, and you would lose sight of it"),
    "tenant_token_not_found": (404, "Token not found"),
    "mfa_policy_needs_own_mfa": (
        409,
        "Sign in with a passkey, or turn on two-factor authentication on your own account, before requiring it of the workspace.",
    ),
    # ---- invitations (#304): routers/tenants.py + routers/invitations.py ---
    "invitation_identifier_blank": (422, "identifier must not be blank"),
    # An email invitation is its emailed link (#410): without mail, invite
    # the account by username.
    "invitation_email_needs_mail": (
        422,
        "Email invitations need email sending; invite the account by username instead",
    ),
    "invitation_already_member": (409, "Already a member of this workspace"),
    "invitation_not_found": (404, "Invitation not found"),
    "invitation_invalid": (400, "This invitation is invalid or has expired."),
    "invitation_access_ended": (
        409,
        "The access this invitation gives has already ended: a new invitation is needed",
    ),
    "invitation_for_another_account": (403, "This invitation is for another account"),
    "invitation_cannot_register": (400, "This invitation can't create an account"),
    # ---- routers/workspace.py ---------------------------------------------
    "personal_workspace_not_empty": (409, "Empty your personal workspace first"),
    # Also `get_context`, and a default workspace set to Personal (#735).
    "personal_workspace_missing": (
        409,
        "You have no personal workspace: create one, or name a tenant with the X-Tenant-ID header",
    ),
    "personal_workspace_not_empty_convert": (409, "Empty your personal workspace before converting"),
}
