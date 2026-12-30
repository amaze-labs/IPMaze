# Configuration

Every setting is an environment variable read at start-up; with Docker
Compose they go in `.env`, and `docker compose up -d` applies a change. Only
`SECRET_KEY` is required — the defaults suit a single instance on a private
network. A commented template is in [`.env.example`](../.env.example).

Booleans are `true` / `false`.

- [Essentials](#essentials)
- [Secrets from files](#secrets-from-files)
- [Network and proxy](#network-and-proxy)
- [Sessions and cookies](#sessions-and-cookies)
- [Accounts and passwords](#accounts-and-passwords)
- [Email (SMTP)](#email-smtp)
- [Single sign-on (OIDC)](#single-sign-on-oidc)
- [Security](#security)
- [Interface](#interface)
- [Logging](#logging)

## Essentials

| Variable | Default | |
| --- | --- | --- |
| `SECRET_KEY` | — (**required**) | Signs the browser sessions, unless `SESSION_SIGNING_PRIVATE_KEY` is set, and the MFA step, the passkey requests and the OIDC state. At least 32 characters: `openssl rand -hex 32`. Changing it logs everybody out; with `SESSION_SIGNING_PRIVATE_KEY` set it only makes people start again a sign-in or a passkey request that is under way. |
| `SESSION_SIGNING_PRIVATE_KEY` | empty | Optional. An Ed25519 private key (unencrypted PEM) that signs the browser sessions instead of `SECRET_KEY`; the MFA step, the passkey requests and the OIDC state stay on `SECRET_KEY`. Setting it, changing it or removing it logs everybody out. Generate one with `openssl genpkey -algorithm ed25519`; in a `.env` file write it on one line, its line breaks as `\n`. Empty = not used. |
| `MFA_ENCRYPTION_KEYS` | empty | Optional. Encrypts the two-factor (TOTP) secrets in the database: a key from `openssl rand -base64 32`, or several separated by commas while you replace one (the first encrypts, all of them decrypt). Empty = stored in clear text. Once set, the app doesn't start without the key its secrets need. See [Encrypting the two-factor secrets](installation.md#encrypting-the-two-factor-secrets). |
| `DATABASE_URL` | empty | Empty = SQLite. A PostgreSQL URL (`postgresql://user:pass@host:5432/db`) uses PostgreSQL instead. See [PostgreSQL](installation.md#postgresql). |
| `DATABASE_FILE` | `/data/database.db` in the image, `database.db` from source | The SQLite file. Ignored when `DATABASE_URL` is set. |

## Secrets from files

`docker inspect` and the Docker API show a container's variables, secrets
included. These can come from a file instead, such as a
[Docker secret](https://docs.docker.com/compose/how-tos/use-secrets/): add
`_FILE` to the name and give the file's path.

`SECRET_KEY`, `SESSION_SIGNING_PRIVATE_KEY`, `MFA_ENCRYPTION_KEYS`,
`DATABASE_URL`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `OIDC_CLIENT_SECRET`

```yaml
# docker-compose.yml: what to add
services:
  ipmaze:
    environment:
      SECRET_KEY_FILE: /run/secrets/ipmaze_secret_key
    secrets:
      - ipmaze_secret_key

secrets:
  ipmaze_secret_key:
    file: ./secrets/ipmaze_secret_key
```

- Each variable is on its own: one can come from a file and another from
  `.env`. The same one with a value both ways stops the start, so take
  `SECRET_KEY` out of `.env`, or leave it empty, when you set
  `SECRET_KEY_FILE`.
- The app runs as uid 1000 and must be able to read the file. Compose mounts it
  with the owner and the permissions it has on the host:
  `sudo chown 1000 secrets/ipmaze_secret_key`, then
  `sudo chmod 400 secrets/ipmaze_secret_key`.
- A file that is missing, unreadable or empty stops the start, and the log names
  the variable. A line break at the end of the file is ignored.
- A PEM key keeps its line breaks in a file, no `\n` needed.
- To move an existing installation, write the **same** value in the file: a new
  `SECRET_KEY` logs everybody out, and without its `MFA_ENCRYPTION_KEYS` the app
  doesn't start.

## Network and proxy

| Variable | Default | |
| --- | --- | --- |
| `FORWARDED_ALLOW_IPS` | `127.0.0.1` | Addresses or CIDRs trusted to set `X-Forwarded-For` / `-Proto`: your reverse proxy as the container sees it. See [Behind a reverse proxy](installation.md#behind-a-reverse-proxy). Never `*` on a reachable instance. The addresses shown for each API token depend on it too. |
| `PUBLIC_BASE_URL` | empty | Public address of the app (`https://ipmaze.example.com`), used in emailed links and for [passkeys](authentication.md#passkeys). **Required with `SMTP_HOST`**: links are never built from the request's address, which a caller can forge. **Required for passkeys**, which need https and a domain name here, the ones people open the app at (or `http://localhost`, with its port, on your own machine); with an IP address or plain http they are not offered. A passkey belongs to the host name: change it and every existing one stops signing in. Read [When passkeys stop working](authentication.md#when-passkeys-stop-working) first: people can be left unable to change how they sign in. Also a trusted origin for the cross-site check on cookie sessions (behind a proxy that rewrites `Host`, an older browser's `Origin` is this one). |
| `CORS_ALLOWED_ORIGINS` | empty in the image | Comma-separated origins allowed to call the API from a browser. Only for a web app served from a different origin; leave empty otherwise. These origins are also trusted by the cross-site check: a browser request that changes something with the session cookie passes only from this app's own origin, `PUBLIC_BASE_URL` or one listed here (API tokens are never checked). |

## Sessions and cookies

| Variable | Default | |
| --- | --- | --- |
| `ACCESS_TOKEN_EXPIRE_SECONDS` | `43200` | How long a browser session lasts from sign-in (12 hours). It is **not** renewed while used: at expiry the user signs in again. `SESSION_SLIDING_ENABLED` is gone (#415): a session any caller could renew would let a stolen cookie live for ever. |
| `COOKIE_SECURE` | `false` | Send the session cookie over HTTPS only, and send HSTS. **Set `true` as soon as the app is on HTTPS.** It also names the cookies with a prefix browsers enforce (`__Host-ipmaze_session`, `__Host-ipmaze_oidc_state`, `__Secure-ipmaze_mfa_pending`, `__Secure-ipmaze_passkey`), so another site under the same domain can't plant one; over plain http they are `ipmaze_session` and so on. |
| `COOKIE_SAMESITE` | `strict` | `strict`, `lax` or `none`. `lax` only when the web app and the API are on different origins; `none` also needs `COOKIE_SECURE=true`. |

## Accounts and passwords

| Variable | Default | |
| --- | --- | --- |
| `AUTH_MODE` | `local` | `local` (username and password) or `oidc` (single sign-on only). Changing it needs a restart. See [Authentication](authentication.md). |
| `REGISTRATION_ENABLED` | `true` | Open sign-up. It is the only way to create a local account, including the first: register, then set `false`. Always off with `AUTH_MODE=oidc`. |
| `EMAIL_REQUIRED` | `false` | Require an email on every account: sign-up asks for it, it can be changed but not removed, and a signed-in account without one is asked for it before the web app opens. With [SMTP](#email-smtp) it also has to be confirmed. API tokens keep working either way. No effect with `AUTH_MODE=oidc`. See [Local accounts](authentication.md#local-accounts). |
| `ACCOUNT_DELETION_GRACE_DAYS` | `0` | Days, from 0 to 365, between a user confirming the deletion of their account and the deletion itself. Meanwhile the account is suspended and they can still cancel. `0` deletes at once. Changing it doesn't move the date of a deletion already confirmed. |
| `PASSWORD_POLICY_ENABLED` | `true` | Passwords of at least 15 characters, nothing else required (NIST SP 800-63B). `false` drops the minimum, for a lab. |
| `PASSWORD_BREACH_CHECK_ENABLED` | `false` | Refuse passwords found in [Have I Been Pwned](https://haveibeenpwned.com/Passwords) (only a hash prefix leaves the server). Needs outbound HTTPS to `api.pwnedpasswords.com`; if it is unreachable the password is accepted. |
| `PASSKEY_DISABLED_ALGORITHMS` | empty | Passkey algorithms to turn off, separated by commas. See [below](#passkey-algorithms). |

#### Passkey algorithms

IPMaze offers these to a new passkey, in this order, and the device takes the
first it can make: `ML-DSA-65`, `ML-DSA-87`, `ML-DSA-44`, `ES384`, `RS256`,
`ES256`. The first three are post-quantum.

`ES256` is last, and temporary. It uses the P-256 curve, which is on its way
out, but Apple Passwords, Google Password Manager, Samsung Pass and Bitwarden
create nothing else today: without it most people could not add a passkey. Two
dates are set to review that: 2027-06-30 to stop offering it to new passkeys,
2027-12-31 to stop accepting the ones that use it.

`PASSKEY_DISABLED_ALGORITHMS=ES256` does both today, without waiting for a
release. An algorithm in the list is neither offered nor accepted: a passkey
already made with it stops signing in at the next start, and works again if you
take the algorithm out of the variable. Before you turn one off, tell the people
who use it, and read
[When passkeys stop working](authentication.md#when-passkeys-stop-working): it
says what they need ready.

Capitals don't matter. A name that isn't one of the six stops the app at
startup, and the log lists the accepted ones. Turning all of them off turns
passkeys off.

## Email (SMTP)

Off until `SMTP_HOST` **and** [`PUBLIC_BASE_URL`](#network-and-proxy) are set.
Then local users get a "Forgot password?" link on the login page and receive a
single-use reset link valid 30 minutes, and a new email address is used only
once the link sent to it is confirmed (24 hours). They are also told when a
[passkey](authentication.md#passkeys) is added to their account or removed.
With `SMTP_HOST` alone the feature stays off and the startup log says
`PUBLIC_BASE_URL` is missing. A `PUBLIC_BASE_URL` that can't be used (no
`http(s)://`, a username or a password in it, an invalid port) turns off both the
emails and the passkeys, and the log says what is wrong with it. See [Local
accounts](authentication.md#local-accounts) and [Password
recovery](authentication.md#password-recovery).

| Variable | Default | |
| --- | --- | --- |
| `SMTP_HOST` | empty | SMTP server. Setting it, with `PUBLIC_BASE_URL`, turns the feature on. |
| `SMTP_PORT` | `587` | |
| `SMTP_USERNAME` / `SMTP_PASSWORD` | empty | If the server needs authentication. |
| `SMTP_STARTTLS` | `true` | STARTTLS, the usual choice on port 587. |
| `SMTP_SSL` | `false` | TLS from the first byte, port 465. Set `SMTP_STARTTLS=false` with it. |
| `SMTP_FROM` | `IPMaze <noreply@SMTP_HOST>` | Sender. Most servers only accept an address they know: set it. |

## Single sign-on (OIDC)

Used when `AUTH_MODE=oidc`. See [Single sign-on](authentication.md#single-sign-on-oidc)
for how accounts are created and an example.

| Variable | Default | |
| --- | --- | --- |
| `OIDC_ISSUER` | — (required) | Issuer URL, no trailing slash. Its `/.well-known/openid-configuration` must be reachable from the container. |
| `OIDC_CLIENT_ID` | — (required) | |
| `OIDC_CLIENT_SECRET` | — (required) | |
| `OIDC_REDIRECT_URI` | — (required) | `https://<your host>/api/auth/oidc/callback`, exactly as registered at the provider. |
| `OIDC_SCOPES` | `openid email profile` | Space-separated. |
| `OIDC_USERNAME_CLAIM` | `preferred_username` | Claim used as the username; falls back to `preferred_username`, then `email`, then `sub`. |
| `OIDC_BUTTON_LABEL` | `Sign in with SSO` | Text of the login button. |
| `OIDC_ALLOWED_EMAILS` | empty (anyone) | Comma-separated list of the emails allowed in; others are refused. Set it with a public provider such as Google. An email the provider marks unverified (`email_verified: false`) is refused; a provider that doesn't send the claim (Microsoft Entra ID by default) is trusted. |
| `OIDC_PROFILE_EDITING_ENABLED` | `true` | `false` = username, name, email and avatar come from the provider at each login and can't be edited in IPMaze. |
| `OIDC_LINK_LOCAL_BY_USERNAME` | — | **Retired**, ignored with a warning at startup. It let a provider identity take over a local account with the same username and email, but a local account's email is never verified: whoever registered first with someone else's address would have received their sign-in. To move a local account's data, export it from that account and import it into the SSO one. |
| `OIDC_STATE_TTL_SECONDS` | `600` | Time allowed for the round trip to the provider. Raise it if logging in there takes long. |

## Security

| Variable | Default | |
| --- | --- | --- |
| `RATE_LIMIT_ENABLED` | `true` | Throttle login, passkeys, registration, the two-factor step, invalid API tokens and imports. See [Hardening](installation.md#hardening-a-public-instance). |
| `CSP_ENABLED` | `true` | Send the Content-Security-Policy. Turn off only to debug a blocked resource. |
| `GRAVATAR_ENABLED` | `true` | Show the [Gravatar](https://gravatar.com) of users who didn't upload an avatar. Its URL carries the MD5 of their email, and every viewer's browser fetches it from gravatar.com. `false` shows their initials instead and sends nothing there. |
| `DOCS_ENABLED` | `true` | Serve the API documentation (`/docs`, `/redoc`, `/openapi.json`, `/llms.txt`). `false` removes all four. |
| `METRICS_ENABLED` | `true` | Serve `/api/metrics`, the caller's workspace in the Prometheus format ([API](api.md#prometheus-metrics)). `false` removes it. |
| `MAX_BODY_BYTES` | `2097152` (2 MB) | Largest request accepted (413 above), on every route but the import. |
| `MAX_IMPORT_BYTES` | `33554432` (32 MB) | Largest import document accepted (`POST /api/import`, 413 above): a backup carries every site photo. Only for a caller who may import (the Personal scope's owner, a workspace's admin); anyone else gets `MAX_BODY_BYTES`. Raise it if a backup with many site photos is refused — and the reverse proxy's own limit with it. |
| `MAX_IMPORT_ROWS` | `50000` | Most rows an import document may hold, every list added up, the lists inside a row (links, DNS servers, a front panel's blocks, a network's ignored devices) included (413 above, nothing changed). A document may also hold 55 keys, values and lists for each of these rows, 2,750,000 by default, which full rows don't reach. It keeps one import from taking the server's time and memory; raise it if a very large workspace's own backup is refused, and the server's memory with it (see [Request size](installation.md#hardening-a-public-instance)). |
| `AUDIT_RETENTION_DAYS` | `90` | Days of audit log kept, and of the addresses [API tokens are used from](authentication.md#where-a-token-is-used-from). |

## Interface

| Variable | Default | |
| --- | --- | --- |
| `UI_NAV_LINKS` | empty | Extra links at the bottom of the sidebar, `Label\|href[\|icon]` separated by `;` — e.g. `Grafana\|https://grafana.lan\|activity;Wiki\|/wiki\|book-open`. External links open in a new tab. Icons: `activity`, `bar-chart-3`, `book-open`, `credit-card`, `external-link`, `globe`, `home`, `layout-dashboard`, `life-buoy`, `link`, `shield`, `terminal`. At most 20 links. |
| `APP_VERSION` | set by the release image | Version shown under the logo, on the sign-in and register pages, at the bottom of the home page, and by `GET /api/version`. |
| `SHOW_VERSION` | `true` | `false` hides the version everywhere: in the app, signed in or not, on the drawings and the printed sheets, in `GET /api/version`, the API documentation and the metrics. |

## Logging

| Variable | Default | |
| --- | --- | --- |
| `LOG_LEVEL` | `INFO` | Level of IPMaze's own messages: `DEBUG`, `INFO`, `WARNING`, `ERROR`. |
| `LOG_FORMAT` | `text` | `json` writes one JSON object per line (`ts`, `level`, `logger`, `request_id`, `message`, and the traceback fields on errors). |
| `LOG_ACCESS_ENABLED` | `true` | One line per request with its status, duration and client address. `false` when the proxy already logs requests. |
| `LOG_UVICORN_LEVEL` | `INFO` | Level of the web server's messages. |
| `LOG_THIRD_PARTY_LEVEL` | `WARNING` | Level of libraries (SQLAlchemy, httpx, …). |
