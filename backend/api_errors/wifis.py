"""Error codes: Wi-Fi password encryption (#351). See api_errors/__init__.py."""

ERRORS: dict[str, tuple[int | None, str]] = {
    # ---- models.py (_check_wifi_password, WifiVaultParams) -----------------
    "wifi_secret_invalid": (422, "Not a valid encrypted Wi-Fi password"),
    "wifi_password_too_long": (422, "Password must be at most {max_chars} characters"),
    "wifi_vault_kdf_invalid": (422, "kdf must be one of {allowed}"),
    # ---- routers/_wifi_vault.py: the scope's all-or-nothing rule -----------
    "wifi_password_must_be_encrypted": (
        422,
        "Wi-Fi passwords are encrypted in this workspace: send the encrypted value",
    ),
    "wifi_password_must_be_plain": (
        422,
        "Wi-Fi passwords are not encrypted in this workspace: send the password itself",
    ),
    "wifi_passwords_hidden": (403, "Your access doesn't include the Wi-Fi passwords"),
    # ---- routers/wifi_vault.py ---------------------------------------------
    "wifi_vault_not_enabled": (409, "Wi-Fi passwords are not encrypted in this workspace"),
    "wifi_vault_stale": (
        409,
        "The Wi-Fi passwords changed in the meantime: reload and try again",
    ),
    # ---- routers/transfer.py -----------------------------------------------
    "import_wifi_password_not_encrypted": (
        422,
        "{label}: the document encrypts Wi-Fi passwords, but this one is not encrypted",
    ),
    "import_wifi_password_needs_vault": (
        422,
        "{label}: an encrypted password needs the document's wifi_vault",
    ),
}
