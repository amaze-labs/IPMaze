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
(`ipmaze-speedtest`, `ipmaze-position`, `ipmaze-mazedns`).

These are deliberate and documented, not vulnerabilities:

- Two-factor (TOTP) secrets are stored in clear text in the database when no
  key is set. `MFA_ENCRYPTION_KEYS` encrypts them
  ([how](docs/installation.md#encrypting-the-two-factor-secrets)); without it
  the app logs a warning at startup, and whoever can read the database can
  read them: protect it like a password store. The key protects a copy of the
  database, not a server somebody else controls. API tokens (`ipmz_…`,
  `ipmzt_…`) and recovery codes are hashed.
- API tokens skip two-factor authentication: they are for scripts.
- Where an account switches it on (Settings → Offline, per device, off by
  default), the browser keeps a copy of the active workspace for reading it
  offline (Cache Storage, what the pages show, Wi-Fi passwords included).
  Signing out deletes it, and so does an expired session the next time
  IPMaze answers; another account signing in on that browser never reads
  it. Leave it off on a computer that isn't yours.
- Encrypted Wi-Fi passwords (opt-in, per workspace) are encrypted in the
  browser with a passphrase the server never receives. They protect against
  whoever reads the server — its database, dumps, backups, logs — not
  against an operator who serves a modified web app to capture the
  passphrase: that is the limit of any encryption done in a web page. The
  server stores the key's salt and a verifier, so a weak passphrase can be
  guessed offline from a copy of the database; the length policy and the
  optional breach check are the mitigation. A lost passphrase is not
  recoverable.
- Registration is open until `REGISTRATION_ENABLED=false`; that is how the
  first account is created.
- The interactive API documentation (`/docs`) is on until `DOCS_ENABLED=false`.
- Login is limited per username as well as per address, but a username over
  its limit still lets the right password in from an address that has been
  idle for a minute, so one address can't lock an account out. A spray from
  many addresses therefore gets up to 15 guesses a minute at one account
  ([details](docs/authentication.md#local-accounts)).

Hardening guidance for a public instance is in
[docs/installation.md](docs/installation.md#hardening-a-public-instance).
