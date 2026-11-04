# Security policy

## Reporting a vulnerability

Please **don't open a public issue**. Report it privately through GitHub:
the repository's *Security* tab → *Report a vulnerability*
([direct link](https://github.com/amaze-labs/IPMaze/security/advisories/new)).

Include what you can of:

- the version (shown under the logo, or `GET /api/version`) and which part —
  the app or one of the integration images;
- how to reproduce it, and what an attacker gains;
- the configuration that matters (`AUTH_MODE`, reverse proxy, …).

IPMaze is maintained in spare time: reports are read and answered as soon as
possible, without a fixed deadline. A fix ships as a new release; the advisory
is published once the release is out, crediting you unless you prefer not.

## Supported versions

Only the **latest release**. Every change to `main` is released, so a fix is
never backported: upgrade to get it.

## Scope

The web app and API (`ghcr.io/amaze-labs/ipmaze`) and the integration images
(`ipmaze-speedtest`, `ipmaze-netbird`, `ipmaze-omada`, `ipmaze-mazedns`).

These are deliberate and documented, not vulnerabilities:

- Workspace service tokens (`ipmzt_…`) are stored in clear text in the
  database, so the workspace settings can show them again; so are two-factor
  (TOTP) secrets, because encrypting them with `SECRET_KEY` would lock every
  enrolled user out when the key rotates. Personal API tokens (`ipmz_…`) and
  recovery codes are hashed. Whoever can read the database can read the
  service tokens and secrets: protect it like a password store.
- API tokens skip two-factor authentication: they are for scripts.
- Registration is open until `REGISTRATION_ENABLED=false`; that is how the
  first account is created.
- The interactive API documentation (`/docs`) is on until `DOCS_ENABLED=false`.

Hardening guidance for a public instance is in
[docs/installation.md](docs/installation.md#hardening-a-public-instance).
