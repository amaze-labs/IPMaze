"""Error codes: auth area (#332). See api_errors/__init__.py."""

ERRORS: dict[str, tuple[int | None, str]] = {
    # ---- routers/users.py -------------------------------------------------
    # Resource not-found shared with mfa.py and tenants.py.
    "user_not_found": (404, "User not found"),
    "registration_managed_by_idp": (403, "Registration is disabled (managed by your identity provider)"),
    "registration_disabled": (403, "Registration is disabled."),
    "username_exists": (400, "Username already exists"),
    "email_required": (422, "An email address is required"),
    "email_taken": (409, "Another account already uses this email address"),
    "password_login_disabled": (403, "Password login is disabled (use Sign in with SSO)"),
    "login_failed": (401, "User not found or incorrect password"),
    "not_your_account": (403, "Forbidden"),
    "profile_managed_by_org": (403, "Profile changes are disabled (managed by your organization)"),
    "current_password_required_email": (403, "Enter your current password to change the email"),
    "current_password_incorrect": (403, "Current password is incorrect"),
    "default_tenant_not_member": (422, "Not a member of that tenant"),
    "hide_personal_needs_default": (422, "Pick a workspace as the default before hiding Personal"),
    "personal_workspace_not_empty": (409, "Empty your personal workspace first"),
    "username_taken": (409, "Username already taken"),
    # #472: also the type of the 422 entry from RegisterRequest /
    # InvitationRegister (`check_username` in models.py).
    "username_invalid": (422, "A username can't contain @ or control characters, nor be blank"),
    "password_change_managed_by_idp": (403, "Password change is disabled (managed by your identity provider)"),
    # A signed-in check of the password: 403, never 401 — the SPA reads a
    # 401 as "signed out" and would drop the user on the login (#455).
    "old_password_incorrect": (403, "Old password is incorrect"),
    "api_token_not_found": (404, "API token not found"),
    "api_token_scope_raise": (
        422,
        "A token's scope can only be lowered: create a new read-write token instead",
    ),
    # ---- routers/mfa.py ---------------------------------------------------
    "mfa_managed_by_idp": (403, "Two-factor authentication is managed by your identity provider"),
    "mfa_local_only": (403, "Two-factor authentication is only available for local accounts"),
    "mfa_password_incorrect": (403, "Password is incorrect"),  # (#455)
    "mfa_already_enabled_turn_off_first": (
        409,
        "Two-factor authentication is already enabled — turn it off first",
    ),
    "mfa_already_enabled": (409, "Two-factor authentication is already enabled"),
    "mfa_setup_required": (400, "Start with /api/users/me/mfa/setup"),
    "mfa_not_enabled": (409, "Two-factor authentication is not enabled"),
    # 401 at the sign-in step (no session yet); the Settings routes raise
    # it as 403 (`status_code=403`), like the password above (#455).
    "mfa_invalid_code": (401, "Invalid code"),
    "mfa_challenge_expired": (401, "MFA challenge expired — sign in again"),
    "mfa_secret_unreadable": (
        503,
        "Two-factor codes can't be checked right now. Contact the administrator.",
    ),
    # ---- routers/passkeys.py ----------------------------------------------
    "passkey_managed_by_idp": (403, "Passkeys are managed by your identity provider"),
    "passkey_unavailable": (
        403,
        "Passkeys need the public address of this installation: https with a domain name",
    ),
    # One answer whatever was wrong: the reason is in the audit log.
    "passkey_login_failed": (401, "This passkey can't be used to sign in"),
    # 401 at sign-in, 403 on the signed-in routes (`take_challenge`), as for
    # `mfa_invalid_code`.
    "passkey_challenge_expired": (401, "The passkey request has expired — try again"),
    "passkey_not_found": (404, "Passkey not found"),
    "passkey_local_only": (403, "Passkeys are only available for local accounts"),
    "passkey_name_invalid": (422, "The name can't contain control characters"),
    # One answer whatever was wrong: the reason is in the log.
    "passkey_registration_failed": (422, "This passkey can't be added"),
    # Whoever has it: whose it is stays unsaid.
    "passkey_already_registered": (409, "This passkey is already registered"),
    "passkey_limit_reached": (409, "An account can have {limit} passkeys at most: remove one first"),
    # ---- identity_proof.py ------------------------------------------------
    "identity_proof_required": (403, "Confirm it is you first: with your password or a passkey"),
    "factor_proof_required": (
        403,
        "The password is not enough for this account: add a two-factor or recovery code, or use a passkey",
    ),
    # One answer whatever was wrong: the reason is in the log.
    "passkey_proof_failed": (403, "This passkey can't be used to confirm it is you"),
    # ---- account_deletion.py ----------------------------------------------
    "account_deletion_changed": (409, "Your workspaces changed meanwhile. Check the list again."),
    "account_deletion_scheduled": (409, "This account is scheduled for deletion. Cancel that first."),
    "active_until_invalid": (422, "Choose a moment in the future, at most {days} days from now"),
    "account_deletion_one_step": (422, "Send exactly one confirmation"),
    "account_deletion_proof_required": (
        403,
        "Confirm it's you before deleting the account (missing: {step})",
    ),
    "account_deletion_username_mismatch": (403, "That isn't your username"),
    "account_deletion_email_code_invalid": (403, "Wrong code"),
    "account_deletion_email_code_spent": (403, "That code is no longer valid. Send a new one."),
    # ---- routers/email_confirm.py, routers/password_reset.py -------------
    "email_link_invalid": (400, "This confirmation link is invalid or has expired. Request a new one."),
    "email_nothing_to_confirm": (409, "There is no email address to confirm"),
    "email_link_limit": (429, "Too many confirmation emails. Try again in an hour."),
    "password_reset_link_invalid": (400, "This reset link is invalid or has expired. Request a new one."),
}
