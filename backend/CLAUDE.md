# backend/CLAUDE.md

Rules for the FastAPI app (`backend/`). The root `CLAUDE.md` (stack, working rules, auth contract, domain model) applies too.

## Tests and migrations

- Backend tests: `cd backend && uv sync --group dev && uv run pytest`. The harness (`backend/tests/conftest.py`) pins env before importing the app, migrates a temp SQLite through the real Alembic chain once per session and truncates every table between tests — so a new migration is exercised by every run. No frontend test runner yet: `npm run typecheck` + a browser walk-through.
- New migration: autogenerate against a freshly migrated scratch DB (`DATABASE_FILE=/tmp/x.db SECRET_KEY=<32+ chars> uv run alembic upgrade head && uv run alembic revision --autogenerate -m "..."`), review it (name FKs like `fk_<table>_<col>_<reftable>`; add `import db_types` when a `UtcDateTime` column is involved — the template doesn't), then `uv run alembic check` must say "No new upgrade operations detected".

## Auth internals

- **MFA (local users, opt-in)**: TOTP + recovery codes, helpers in `backend/mfa.py`, routes in `backend/routers/mfa.py`. `POST /api/login` on an enrolled user sets NO session: it returns `{"mfa_required": true}` and an `mfa_pending` cookie (HttpOnly, `Path=/api/login`, 5 min, JWT with `purpose: "mfa"`); `POST /api/login/mfa {code}` completes it. `verify_jwt` refuses ANY token carrying a `purpose` claim — keep it that way, it's what stops the challenge from being used as a session. The management routes (`/api/users/me/mfa*`) are cookie-session only (403 for `ipmz_` tokens, 403 in OIDC mode). `ipmz_` tokens bypass MFA by design. Enabling bumps `session_version`. Spec: `docs/superpowers/specs/2026-08-29-mfa-totp-design.md`.
- **Password recovery (local users, needs SMTP)**: `backend/mailer.py` (plain SMTP, off unless `SMTP_HOST`), `backend/password_reset.py` + `routers/password_reset.py`. `POST /api/auth/password-reset/request {identifier}` (email any case, or username) always answers the **same 200 body**, does the same work whether an account matched, sends from a `BackgroundTasks` task and logs no identifier — keep it that way, it is what stops enumeration. Token: 256-bit `secrets`, stored as SHA-256 on `User.password_reset_token_hash`, 30 min, single-use, latest-wins. `…/confirm {token, new_password}` applies the password policy before consuming the token, bumps `session_version` (all sessions out), leaves MFA alone. Both are 404 with SMTP unset or in OIDC mode; `/api/auth/config` exposes `password_reset_enabled`. The SPA pages are `/forgot-password` and `/reset-password?token=`.

## Database, scoping, migrations

- Alembic config in `backend/alembic/`, SQLite **batch mode** enabled (required for `ALTER TABLE` support). Schema source of truth = `backend/models.py`.
- `alembic/env.py` turns SQLite **foreign keys OFF for the migrations** and back on after. Never remove it: the app engine enables them on every connection, and a batch migration that rebuilds a table (`alter_column`, a constraint) DROPs the original — with foreign keys on, that DROP runs every `ON DELETE CASCADE` / `SET NULL` pointing at it (rebuilding `site` wiped every network, appliance and site VPN). `tests/test_migrations_keep_rows.py` migrates a POPULATED database across a rebuild and pins it; the rest of the suite migrates an empty one and cannot see it.
- Generate a migration: `cd backend && uv run alembic revision --autogenerate -m "<msg>"`. Always review the generated file before committing.
- Apply: automatic on app startup. Manual: `cd backend && uv run alembic upgrade head`.
- Tables: `User`; shared workspaces `Tenant` + `TenantMembership` (roles `admin` / `manager` / `viewer`) + `TenantToken` (`ipmzt_`, `manager` / `viewer` only); `AuditEvent`; and the resources (sites, networks, hosts, interfaces, VIPs, clusters, labels, Wi-Fis, appliances with ports and links, bonds, bridges, reservations, site VPNs, overlays with members and routes). A resource row carries `user_id` AND `tenant_id`: a personal row is `tenant_id IS NULL`, owned by `user_id`; a workspace's row carries its `tenant_id` (and the creator's `user_id`, NULL when a service token made it).
- **Scoping**: every resource route depends on `get_context` → `RequestContext` and reads / writes through `routers/_scope.py` (`scope_list`, `scoped_get`, `ctx_owns`, `owner_fields`) — never a hand-written `user_id ==` filter. Personal scope is `user_id == ctx.user_id AND tenant_id IS NULL`; workspace scope (the `X-Tenant-ID` header, or an `ipmzt_` token) is `tenant_id == ctx.tenant_id`. Writes call `require_write(ctx)` (a `viewer` is read-only), workspace administration `require_admin`. Only the account routes (users, MFA, tenants, workspace conversion) work on `user_data["user_id"]` directly.

## Logging

- App logger is `ipmaze.*` — get sub-loggers via `get_logger("name")` from `logging_config`.
- A single text formatter feeds every backend channel: `ipmaze`, `uvicorn`, `uvicorn.error`, `uvicorn.access`. Output shape is `YYYY-MM-DDTHH:MM:SS[+ZZZZ] [LEVEL] name req=<id>: msg`. Set `LOG_FORMAT=json` for one JSON object per line (Loki/ELK/CloudWatch).
- `request_id` is propagated via a `ContextVar` in `logging_config.py` (`request_id_var`). A `RequestIdFilter` stamps every record so the formatter never `KeyError`s. Default `-` outside of HTTP requests (startup, migrations, …).
- The image starts the app with `uvicorn main:app`, NOT `fastapi run` (#283): fastapi-cli imports `main.py` first and only then hands uvicorn its own `log_config`, which re-installs uvicorn's handlers over `configure_logging()` (every request logged twice, uvicorn lines outside `LOG_FORMAT`). uvicorn applies its config first and imports the app after, so ours wins. (`fastapi dev` has the same effect locally; cosmetic there.)
- The access log is the FastAPI middleware in `main.py`, not `uvicorn.access` — the latter is silenced (level `WARNING`) by `configure_logging()` when `LOG_ACCESS_ENABLED=true` (the default) so we don't emit two lines per request. Disable the middleware itself with `LOG_ACCESS_ENABLED=false` when a reverse proxy already logs HTTP traffic.
- The middleware honors an inbound `X-Request-ID` header (slugified to `[A-Za-z0-9._-]{1,64}`, otherwise replaced with a fresh `uuid4().hex[:12]`) and echoes it back as `X-Request-ID` on the response.
- Noisy third parties (`sqlalchemy.engine`, `httpx`, `httpcore`, `passlib`, `python_multipart`, `urllib3`) are capped at `LOG_THIRD_PARTY_LEVEL` (default `WARNING`). The root logger is intentionally left unconfigured.
- `backend/alembic/env.py` MUST call `fileConfig(..., disable_existing_loggers=False)`. The stdlib default (`True`) silently flips `Logger.disabled = True` on every existing logger not declared in `alembic.ini` — including `ipmaze.*` — which kills the access log for the rest of the process lifetime. Don't reintroduce the default. And the app skips that `fileConfig` altogether (#284): `_run_migrations` sets `cfg.attributes["configure_logger"] = False`, because the ini hangs a handler in its own format on the root logger; `configure_logging()` routes `alembic` through ours instead. Only the CLI loads the ini's logging. Likewise nothing logs at import time in a module `main.py` imports before `configure_logging()` (the `COOKIE_SECURE` warning lives in `main.py` for that reason) — such a record has no handler yet and comes out bare on stderr. `tests/test_startup_logging.py` pins the root-logger half.
- Audit: `audit.py` records security and application events as `AuditEvent` rows — a middleware after the access log, plus explicit `record_audit` calls on the auth paths. A workspace admin reads them at `/api/tenants/{id}/audit`. Kept `AUDIT_RETENTION_DAYS` (90), pruned opportunistically (about one insert in `_PRUNE_THROTTLE` = 50).

## HTTP status discipline

- Endpoints that **create a resource** answer `201 Created` (`status_code=201` on the `@router.post`): sites, wifis, networks, interfaces, hosts, vips, clusters, labels, bonds, appliances, ports, site-vpns, links, bridges, reservations, overlays and their members and routes, tenants, convert-to-tenant, members, tokens. Everything else — actions (login, connect, agent report, import), edits, deletes — answers `200`, except `PUT /api/sites/{id}/public-ip` (`204`, no body). `tests/test_status_codes.py` pins the exact set from `/openapi.json`; keep it in step when adding a create.

## Output discipline

- **No exported UUIDs**: `/api/export` serializes resources with local `_ref` strings (`s_0`, `n_3`, ...). The importer maps them to fresh UUIDs in the caller's CURRENT scope (`owner_fields(ctx)`: personal, or the active workspace — admins only there). Any `id`/`user_id`/`created_at` field in the import payload is silently dropped (`extra="ignore"`).
- **Avatar storage**: `User.avatar_base64` holds RAW base64 (no `data:image/...;base64,` prefix). Frontend strips the prefix before upload and rebuilds the data URL at render. Max ~100KB chars validated server-side.
- **Versioning**: `APP_VERSION` env (baked at build time via `ARG`/`ENV` in Dockerfile) exposed by `GET /api/version`. Frontend reads it via useQuery and renders the tag in sidebar; empty value → tag hidden.

## Gotchas

- `GET /api/hosts/overview` lives in its own router (`routers/host_overview.py`) that must be included before `hosts.router` in `main.py` — the other order sends `/api/hosts/overview` to the UUID-typed `/api/hosts/{host_id}` and answers 422.
- `GET /api/sites/overview` (`routers/site_overview.py`) likewise must be included before `sites.router`, for the same reason with `/api/sites/{site_id}`.
- The OIDC router is mounted only when `AUTH_MODE=oidc`. `auth_config` is materialised at import time → switching mode requires a full process restart.
- The static API token is stored in cleartext (intentional — UI shows it in Settings). Cap length and entropy in code, but don't hash.
- The TOTP secret (`User.mfa_secret`) is cleartext too, on purpose: encrypting it under `SECRET_KEY` would turn a key rotation into a lockout of every enrolled user. Recovery codes ARE hashed (SHA-256 — 50-bit codes, no argon2).
- `_host_site()` in `backend/routers/topology.py` MUST keep skipping interfaces on a network that is some overlay's `network_id`. An overlay network lives at one arbitrary Site for schema reasons; letting it vote makes every host that joins an overlay ambiguous and therefore site-less across the whole graph.
- An overlay route's `network_id` is set ONLY on an exact CIDR match (enforced in `routers/overlays.py`). An advertised address is usually a site supernet (`10.10.0.0/16`) containing several IPMaze networks; that case stores the CIDR with `network_id` NULL and is matched by containment at read time. Don't "fix" it by creating the supernet as a Network — it pollutes IPAM and distorts subnet-usage.
- `next_ip` excludes the DHCP pool (`dhcp_start..dhcp_end`) as an integer range, never a materialised set — a /16 pool would be 65k strings. Suggesting an address inside the pool hands out something the DHCP server will lease again.

## Speedtest agent (sidecar)

- The agent calls **`POST /api/sites/{site_id}/agent/report`** (writes a `SiteSpeedtest` row + optionally refreshes `Site.current_public_ip` / `public_ip_updated_at`); the SPA reads the history from **`GET /api/sites/{site_id}/speedtests`** (newest first). Both live in `backend/routers/sites.py` and go through `get_context` like every resource; the report also needs `require_write` + `require_site_writable` (a `viewer` gets 403) — no separate "agent identity" model.
- `PUT /api/sites/{site_id}/public-ip` (`204`) updates only the public address, for a cron job without a speedtest (`deploy/k8s/cronjob-public-ip.yaml`).
- Authentication: the agent uses an ordinary API token — a user's `ipmz_…`, or a workspace's `ipmzt_…` with the `manager` role. Don't add a new auth mode for it; if you change the token format, the agent breaks silently.
- Retention is server-side and bounded: every report prunes rows older than `SPEEDTEST_RETENTION_DAYS` (30 d) for that site. Don't reintroduce client-side cleanup.
- The agent is optional and transparent (#190): the SPA shows speedtest data only when it exists and never asks for an agent on the site page; the set-up help is in the site Edit modal. `Site.speedtest_expected` (default false) is the user's opt-in "warn me when no agent reports here" — the server never refuses or alters a report because of it.
- Agent payload contract: `download_mbps` and `upload_mbps` are in **Mbit/s** (the CLI returns bytes/s — convert at the agent boundary, not in the API). `public_ip` is optional; when omitted, the API leaves the Site row untouched.
