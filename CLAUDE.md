# CLAUDE.md

Project context for Claude Code working on **IPMaze** — a lightweight IPAM (IP Address Management) tool for homelabs and small networks.

## Stack

- **Backend**: FastAPI + SQLModel + SQLite, Python 3.10+, uv for deps. Single `database.db` per user-installation (no postgres for now). Migrations: Alembic with batch mode for SQLite, `alembic upgrade head` runs automatically in the lifespan.
- **Frontend**: React 19 + Vite + TypeScript + HeroUI + Tailwind 4 (CSS-first — there is no `tailwind.config.js`). Server state: TanStack Query. Forms: React Hook Form + Zod. Maps: Leaflet + react-leaflet. PWA via `vite-plugin-pwa`.
- **Deployment**: single Docker image (Dockerfile is 3-stage). SPA served by FastAPI's `StaticFiles` on port 8000 — no nginx, no CORS in prod.

## Repository layout

- `backend/` — FastAPI app: `main.py`, `dependencies.py`, `models.py`, `routers/`, `alembic/`. API surface is auto-described by FastAPI at `/openapi.json` (Swagger UI at `/docs`) — no custom collection file to maintain.
- `frontend/` — Vite SPA: `src/{api,auth,components,pages,theme,lib,styles}/`, `public/`, `scripts/`.
- `integrations/` — **every** standalone sidecar, one folder per integration. None of them is imported by the backend: each has its own language, image, workflow and lifecycle, and talks to IPMaze over the public API with an `ipmz_…` (or tenant `ipmzt_…`) token. Each folder owns a `Dockerfile`, a `README.md` and a `.env.example`; configuration is env-only. A new integration goes here, never at the repo root.
  - `integrations/speedtest/` — Go speedtest agent (`main.go` + `go.mod`, standard library + `log/slog` only, built as a static binary with `CGO_ENABLED=0`). Runtime image is alpine + the Ookla `speedtest` CLI downloaded from `install.speedtest.net` at build time (~30 MB). `.github/workflows/build-speedtest-test.yml` publishes it to GHCR as `ipmaze-speedtest:dev`. One instance per Site. Config is entirely via env: `IPMAZE_URL`, `IPMAZE_SITE_ID`, `IPMAZE_TOKEN` are required; `AGENT_INTERVAL_SECONDS`, `AGENT_SPEEDTEST_SERVER_ID`, `AGENT_SPEEDTEST_TIMEOUT_SECONDS`, `AGENT_HTTP_TIMEOUT_SECONDS`, `AGENT_REPORT_PUBLIC_IP`, `AGENT_PUBLIC_IP_URL`, `AGENT_LOG_LEVEL` are optional. Canonical template in `integrations/speedtest/.env.example`; full table in `integrations/speedtest/README.md`. Server-side retention of speedtest history is 30 days, pruned on every report.
  - `integrations/netbird/` — Python NetBird → IPMaze one-way sync (`netbird_sync/` package + `tests/`, `python -m unittest discover -s . -t . -p "test_*.py"`). **Account-wide: one container, NO `IPMAZE_SITE_ID`** — a NetBird account spans every location, so each route's Site is resolved from NetBird's own labels (peer groups first, then the network name exact, then on a `-` boundary so `azzate-net` finds `azzate`), skipping on ambiguity. Peers become overlay members; setup-key peers are `server` and get a Host (matched by hostname to an existing one, never duplicated — only a `wt0` interface is added to it), user-enrolled peers are `user_device` with no Host. Advertised subnets become overlay routes; a supernet is linked by containment and **never created as a Network**. Set `NETBIRD_OVERLAY_SITE` + `NETBIRD_OVERLAY_SUBNET` (all-or-nothing) to record peer addresses on interfaces instead of member rows. `.github/workflows/build-netbird-test.yml` publishes `ipmaze-netbird:dev` (manual, like every other image), and `verify-netbird.yml` verifies it automatically (see the workflows bullet). Spec: `docs/superpowers/specs/2026-09-08-netbird-integration-design.md`.
  - `integrations/omada/` — Python TP-Link Omada → IPMaze one-way sync (`omada_sync/` package + `tests/`, `python -m unittest discover -s tests`). Mirrors one Omada site's networks / devices / clients into one IPMaze Site every `SYNC_INTERVAL_SECONDS`; `--check` validates config + both ends, `DRY_RUN` / `RUN_ONCE` bound a single cycle. Every mirrored row carries `external_source` + `external_id` and the sync only ever touches rows carrying its own `external_source` — manual IPMaze data is never modified. `.github/workflows/build-omada-test.yml` publishes `ipmaze-omada:dev`.
- `Dockerfile` + `docker-compose.yml` + `.env.example` (root, for docker) — `backend/.env.example` for dev.
- `.github/workflows/` — two families. **`build-*.yml`** are manual (`workflow_dispatch`) multi-arch image builds that PUBLISH to GHCR, one per image: the API (`build-test.yml`) and each integration (`build-speedtest-test.yml`, `build-netbird-test.yml`, `build-omada-test.yml`). **`verify-*.yml`** publish NOTHING and run automatically on PRs/pushes touching their paths — `verify-backend.yml` (pytest + `alembic check` for model/migration drift), `verify-frontend.yml` (`npm ci` + typecheck + build), `verify-netbird.yml` / `verify-omada.yml` (unit tests + no-push image build + a smoke test), `verify-speedtest.yml` (`go vet` in the Dockerfile's own toolchain + no-push build + smoke test). Each smoke test starts the built image with no configuration and asserts exit code 2 with the missing variables named — a build proves the layers assemble, the smoke test proves the thing can start. Keep verify caches on their own scopes (`*-verify`); sharing a scope with a publish workflow would let a CI build poison a released image's layers. All run a `linux/amd64` job on `ubuntu-latest` and a `linux/arm64` job on GitHub's native `ubuntu-24.04-arm` runner, push by digest, then a `merge` job uses `docker buildx imagetools create` to assemble the manifest list and apply `IMAGE_TAG` — `dev` for every image, deliberately uniform (netbird and omada used to publish `test-latest`; don't reintroduce the split). No QEMU. The `merge` step retries: GHCR intermittently 404s a per-platform manifest it accepted seconds earlier (the digest is already in the registry as an untagged version), which used to fail an otherwise perfect build — don't remove the retry. A new integration gets a copy of one of these with its own image name, `context:`, cache scope and digest-artifact name — those four must all change together or two integrations will poison each other's cache.

## Operating rules from the user

1. **Always respond with code-block instructions for Claude Code** (the user copies them to apply). Use 4-backtick outer fences when the prompt contains internal 3-backtick blocks.
2. **Commit messages**: conventional commits, with this co-author trailer:
       Co-authored-by: Claude <noreply@anthropic.com>
3. **Push when the work is done** — commit on the current branch and push it. (This replaces an earlier "never push" rule.)
4. **Work on the current branch**.
5. **Tracked issues close themselves**: reference the issue from every commit that implements it, and make the LAST one `Closes #<n>` so the push closes it. List the full SHAs in the issue too when a close needs explaining.

## Local dev quick reference

- Backend: `cd backend && uv sync && uv run fastapi dev main.py` (auto-reload, :8000).
- Frontend: `cd frontend && ./start-dev.sh` — wrapper that verifies node/npm, probes the backend `/health` (warns if it's not up yet), runs `npm install` on first run, then starts Vite on :5173. Manual flow if you prefer: `npm install && npm run dev`.
- Reset DB: `rm backend/database.db` and restart backend (Alembic recreates schema).
- Backend tests: `cd backend && uv sync --group dev && uv run pytest`. The harness (`backend/tests/conftest.py`) pins env before importing the app, migrates a temp SQLite through the real Alembic chain once per session and truncates every table between tests — so a new migration is exercised by every run. No frontend test runner yet: `npm run typecheck` + a browser walk-through.
- New migration: autogenerate against a freshly migrated scratch DB (`DATABASE_FILE=/tmp/x.db SECRET_KEY=<32+ chars> uv run alembic upgrade head && uv run alembic revision --autogenerate -m "..."`), review it (name FKs like `fk_<table>_<col>_<reftable>`; add `import db_types` when a `UtcDateTime` column is involved — the template doesn't), then `uv run alembic check` must say "No new upgrade operations detected".
- Build prod-like: `docker compose build && docker compose up -d`.

## Configuration single source of truth

Backend env vars: defaults live in Python (`os.getenv("X", "default")`) or in the Dockerfile's `ENV` block. **Don't duplicate defaults in `docker-compose.yml`** — the compose file only fails-fast on missing `SECRET_KEY` and passes `.env` through via `env_file`. Adding `${VAR:-default}` per-var to compose is forbidden: it diverges from the code default and lies to operators.

Two `.env.example` files exist:
- `backend/.env.example` — dev use (uv run).
- `.env.example` at repo root — docker compose use.
Keep them in sync.

## Auth contract (immutable)

- `verify_jwt` in `backend/dependencies.py` is the SINGLE gate. It returns `{"user_id": UUID, "username": str}` — **never add keys to this dict**, downstream callers depend on the shape.
- Two channels (breaking change vs. earlier hybrid Bearer-JWT behaviour):
  - `access_token` HttpOnly cookie — JWT session (used by the SPA, and by Swagger via same-origin cookie).
  - `Authorization: Bearer ipmz_<token>` — static long-lived API token (CLI, speedtest agent). NOT a session.

  JWTs passed via `Authorization: Bearer <jwt>` are NO LONGER accepted. The endpoint returns 401 with an explanatory message ("JWT bearer tokens are not accepted. Use the access_token cookie or a static ipmz_ API token.") — `verify_jwt` does NOT silently fall through to the cookie when an `Authorization` header is present.
- Sliding sessions on the cookie path: when `SESSION_SLIDING_ENABLED=true` (default), every authenticated request past the 50% mark of the JWT's lifetime triggers a fresh `Set-Cookie` with `exp = now + ACCESS_TOKEN_EXPIRE_SECONDS`. So `ACCESS_TOKEN_EXPIRE_SECONDS` behaves as an inactivity timeout — an active user is never logged out mid-session; an idle one still expires at the original `exp`. Cookie-only — static `ipmz_` tokens never have an expiry and never get rewritten. Disable for fixed-lifetime sessions with `SESSION_SLIDING_ENABLED=false`.
- **MFA (local users, opt-in)**: TOTP + recovery codes, helpers in `backend/mfa.py`, routes in `backend/routers/mfa.py`. `POST /api/login` on an enrolled user sets NO session: it returns `{"mfa_required": true}` and an `mfa_pending` cookie (HttpOnly, `Path=/api/login`, 5 min, JWT with `purpose: "mfa"`); `POST /api/login/mfa {code}` completes it. `verify_jwt` refuses ANY token carrying a `purpose` claim — keep it that way, it's what stops the challenge from being used as a session. The management routes (`/api/users/me/mfa*`) are cookie-session only (403 for `ipmz_` tokens, 403 in OIDC mode). `ipmz_` tokens bypass MFA by design. Enabling bumps `session_version`. Spec: `docs/superpowers/specs/2026-08-29-mfa-totp-design.md`.
- **Password recovery (local users, needs SMTP)**: `backend/mailer.py` (plain SMTP, off unless `SMTP_HOST`), `backend/password_reset.py` + `routers/password_reset.py`. `POST /api/auth/password-reset/request {identifier}` (email any case, or username) always answers the **same 200 body**, does the same work whether an account matched, sends from a `BackgroundTasks` task and logs no identifier — keep it that way, it is what stops enumeration. Token: 256-bit `secrets`, stored as SHA-256 on `User.password_reset_token_hash`, 30 min, single-use, latest-wins. `…/confirm {token, new_password}` applies the password policy before consuming the token, bumps `session_version` (all sessions out), leaves MFA alone. Both are 404 with SMTP unset or in OIDC mode; `/api/auth/config` exposes `password_reset_enabled`. The SPA pages are `/forgot-password` and `/reset-password?token=`.
- `AUTH_MODE` env: `local` (default) or `oidc`. OIDC flow uses Authorization Code + PKCE; identity is bound to `User.oidc_sub`, never to `username` (users can rename freely).
- On OIDC username collision at provisioning, **suffix with 8-hex random** (`alice-a3f9c1d2`), don't reject. The user can rename in Settings afterwards.
- NIST SP 800-63B Rev 4 password policy: **length-only** (15 char min when `PASSWORD_POLICY_ENABLED=true`, which is the default). NO composition rules (no uppercase/digit/symbol obligations). Don't reintroduce them. Optional HIBP breach check via `PASSWORD_BREACH_CHECK_ENABLED` env (default off, fail-open on HIBP downtime — the length policy stays the enforced baseline).

## Frontend patterns

- API client: `frontend/src/api/client.ts` (`apiFetch`). 401 dispatches `ipmaze:unauthorized` window event (clears the user via AuthContext). Public endpoints should opt out with `skipAuthEvent: true` (`/api/version`, `/api/auth/config`, `/api/auth/password-policy`).
- Theme: `ThemeContext` controls dark/light AND accent color. Accent is HSL-generated from a user-picked hex, applied as CSS variables on `:root` (`--heroui-primary-*`, `--accent-*`). Gradients and glow shadows are declared in `frontend/src/styles/globals.css` (`@utility` / `@theme`) and reference these vars with hardcoded violet as fallback; `frontend/scripts/check-accent-css.mjs` fails the build if any of them stops doing so. **Don't hardcode hex colors in components** — use `text-primary-*`, `bg-primary/*`, or the accent CSS vars.
- Tailwind 4 is configured **in CSS**, at the top of `frontend/src/styles/globals.css`: `@import "tailwindcss"`, `@plugin "../../hero.js"` (HeroUI's palette and layout options — that file is the only thing left of the old `tailwind.config.js`), `@source` and `@custom-variant dark`. `@tailwindcss/vite` does the build; there is no `postcss.config.js` and no autoprefixer. Three things bite:
  - `@source` needs the **directory** form (`"../../node_modules/@heroui"`). A glob in an intermediate path segment matches nothing, silently, and the whole HeroUI stylesheet disappears from the bundle. `@heroui/theme` is a direct devDependency only so that path stays where it is.
  - A `*/` inside a CSS comment ends the comment. Writing a glob like that in prose there breaks the stylesheet with a parse error 200 lines further down.
  - Two v4 preflight defaults are pinned back to their v3 values in `@layer base` (border colour `#e5e7eb` instead of `currentColor`, pointer cursor on buttons). Plenty of rows here say just `border` with no colour — don't remove the shim.
- PWA: SW config in `frontend/vite.config.ts`. `runtimeCaching` declares `NetworkOnly` for `/api/*` and `/health`. New-version detection via `onNeedRefresh` callback in `main.tsx` + `PwaUpdatePrompt` banner.
- Safe-area: utilities `.pt-safe-top` / `.pb-safe-bottom` in `globals.css` use `max(env(safe-area-inset-*), <minimum>)` so they keep a floor padding even outside iOS standalone.
- Custom sidebar links: `UI_NAV_LINKS` (`Label|href[|icon];…`, parsed in `backend/ui_links.py`, served by `GET /api/ui/links`, authenticated) render as plain `<a>` rows above Settings in `Sidebar.tsx`; icons resolve through the `LINK_ICONS` allowlist there, external hrefs open in a new tab. A path served by something in front of IPMaze must also be in the SW `navigateFallbackDenylist` in `vite.config.ts`, or the service worker answers it with the SPA.
- Logo: `/logo.jpg` in `public/`. Used in Sidebar, LoginPage, AppShell mobile header. Source for PWA icon generation (`@vite-pwa/assets-generator`).

## Database / migrations

- Alembic config in `backend/alembic/`, SQLite **batch mode** enabled (required for `ALTER TABLE` support). Schema source of truth = `backend/models.py`.
- Generate a migration: `cd backend && uv run alembic revision --autogenerate -m "<msg>"`. Always review the generated file before committing.
- Apply: automatic on app startup. Manual: `cd backend && uv run alembic upgrade head`.
- The DB has a single user model (`User`) plus per-user-owned resources (sites, networks, hosts, vips, clusters, wifis, labels, interfaces, site_vpns, overlays + overlay_members + overlay_routes). Every protected query MUST filter by `user_id == user_data["user_id"]`.

## Logging

- App logger is `ipmaze.*` — get sub-loggers via `get_logger("name")` from `logging_config`.
- A single text formatter feeds every backend channel: `ipmaze`, `uvicorn`, `uvicorn.error`, `uvicorn.access`. Output shape is `YYYY-MM-DDTHH:MM:SS[+ZZZZ] [LEVEL] name req=<id>: msg`. Set `LOG_FORMAT=json` for one JSON object per line (Loki/ELK/CloudWatch).
- `request_id` is propagated via a `ContextVar` in `logging_config.py` (`request_id_var`). A `RequestIdFilter` stamps every record so the formatter never `KeyError`s. Default `-` outside of HTTP requests (startup, migrations, …).
- The access log is the FastAPI middleware in `main.py`, not `uvicorn.access` — the latter is silenced (level `WARNING`) by `configure_logging()` when `LOG_ACCESS_ENABLED=true` (the default) so we don't emit two lines per request. Disable the middleware itself with `LOG_ACCESS_ENABLED=false` when a reverse proxy already logs HTTP traffic.
- The middleware honors an inbound `X-Request-ID` header (slugified to `[A-Za-z0-9._-]{1,64}`, otherwise replaced with a fresh `uuid4().hex[:12]`) and echoes it back as `X-Request-ID` on the response.
- Noisy third parties (`sqlalchemy.engine`, `httpx`, `httpcore`, `passlib`, `python_multipart`, `urllib3`) are capped at `LOG_THIRD_PARTY_LEVEL` (default `WARNING`). The root logger is intentionally left unconfigured.
- `backend/alembic/env.py` MUST call `fileConfig(..., disable_existing_loggers=False)`. The stdlib default (`True`) silently flips `Logger.disabled = True` on every existing logger not declared in `alembic.ini` — including `ipmaze.*` — which kills the access log for the rest of the process lifetime. Don't reintroduce the default.

## HTTP status discipline

- Endpoints that **create a resource** answer `201 Created` (`status_code=201` on the `@router.post`): sites, wifis, networks, interfaces, hosts, vips, clusters, labels, bonds, appliances, ports, site-vpns, links, bridges, tenants, convert-to-tenant, members, tokens. Everything else — actions (login, connect, agent report, import), edits, deletes — answers `200`. `tests/test_status_codes.py` pins the exact set from `/openapi.json`; keep it in step when adding a create.

## Output discipline

- **No exported UUIDs**: `/api/export` serializes resources with local `_ref` strings (`s_0`, `n_3`, ...). The importer maps them to fresh UUIDs owned by the importing user. Any `id`/`user_id`/`created_at` field in the import payload is silently dropped (`extra="ignore"`).
- **Avatar storage**: `User.avatar_base64` holds RAW base64 (no `data:image/...;base64,` prefix). Frontend strips the prefix before upload and rebuilds the data URL at render. Max ~100KB chars validated server-side.
- **Versioning**: `APP_VERSION` env (baked at build time via `ARG`/`ENV` in Dockerfile) exposed by `GET /api/version`. Frontend reads it via useQuery and renders the tag in sidebar; empty value → tag hidden.

## Gotchas / explicit "don'ts"

- Don't reintroduce hardcoded hex in components for accent purposes (it bypasses the user's choice).
- Don't cache `/api/*` in the service worker (would swallow `Set-Cookie` on login/oidc-callback).
- Don't add `localStorage` reads/writes that bypass `ThemeContext` for theme/accent.
- Don't change the `verify_jwt` return shape.
- Don't add per-var `${VAR:-default}` lines to `docker-compose.yml`.
- The OIDC router is mounted only when `AUTH_MODE=oidc`. `auth_config` is materialised at import time → switching mode requires a full process restart.
- The static API token is stored in cleartext (intentional — UI shows it in Settings). Cap length and entropy in code, but don't hash.
- The TOTP secret (`User.mfa_secret`) is cleartext too, on purpose: encrypting it under `SECRET_KEY` would turn a key rotation into a lockout of every enrolled user. Recovery codes ARE hashed (SHA-256 — 50-bit codes, no argon2).
- HA placement (VM → parent nodes) is INDEPENDENT of the VM's own cluster (#133). `Host.cluster_id` says what a host *runs* (k8s, Proxmox VE, …), `host_parent` says which physical nodes a VM *runs on*; they never compete for the same field, so a VM can be a k8s member and still record its hypervisor node. A VM is NOT a member of the hypervisor cluster — a cluster's guests are DERIVED from the placement sets (like a host's Site is derived in `topology.py`), never stored. Three rules survive and must stay: a parent is `physical`, only a `virtual` host has parents, and **every eligible node of one VM belongs to the same cluster** — failover peers have to be coherent with each other, and it keeps the derived guest list unambiguous. The primary (`Host.parent_host_id`) is OPTIONAL: empty with a non-empty set means "current node unknown", which is the honest answer under HA. Never re-introduce the `eff_set[0]` fallback in `routers/hosts.py` or the importer — a failover falsifies a guessed primary immediately, same reasoning as the overlay bullet below. When a physical node's cluster changes, call `prune_inconsistent_parents` (`backend/routers/_ha.py`) AFTER the new `cluster_id` is flushed; deleting a cluster moves its nodes to NULL together, so they still agree and no placement is touched.
- Overlays (`overlay` / `overlay_member` / `overlay_route`) are PROVIDER-AGNOSTIC. `provider` is a free string and nothing in `backend/` may branch on it — no vendor names, no vendor API calls, no vendor naming conventions in core. Site resolution, host matching and subnet policy all belong to the integration that fills the tables. `topology` (`mesh`/`hub_spoke`) and member `kind` (`server`/`user_device`/`unknown`) ARE closed sets, because behaviour depends on them. Spec: `docs/superpowers/specs/2026-09-08-overlay-model-design.md`.
- Nothing about an overlay's *state* is stored: redundancy, the active router, up/degraded/down and subnet containment are all derived in `topology.py` from the members' `connected` flag and the routes' metrics. Don't add an `is_primary`, an `active_router_id` or a stored site-pair table — a failover would falsify it immediately.
- `_host_site()` in `backend/routers/topology.py` MUST keep skipping interfaces on a network that is some overlay's `network_id`. An overlay network lives at one arbitrary Site for schema reasons; letting it vote makes every host that joins an overlay ambiguous and therefore site-less across the whole graph.
- An overlay route's `network_id` is set ONLY on an exact CIDR match (enforced in `routers/overlays.py`). An advertised address is usually a site supernet (`10.10.0.0/16`) containing several IPMaze networks; that case stores the CIDR with `network_id` NULL and is matched by containment at read time. Don't "fix" it by creating the supernet as a Network — it pollutes IPAM and distorts subnet-usage.
- `Interface.addressing` (`static`/`dhcp`/`none`, #134) is a CLOSED set — validation branches on it. It exists because a NULL `ip` used to mean three different things at once. `dhcp` requires a network and forbids an IP (the address is real but the DHCP server owns it, and a lease moves); `none` forbids an IP (#67: bridge member, VM uplink, trunk port); `static` is an address we own. Enforced once in `validate_interface_placement` (`backend/routers/_ip_validation.py`), shared with the bonds router. A caller that omits the field gets it INFERRED from the IP (present ⇒ `static`, absent ⇒ `none`) on create, on import, and on an update that touches `ip` — that's what keeps pre-#134 clients and backups meaningful; `dhcp` is only ever explicit and is never inferred away. Don't give a DHCP row an `ip` "just to remember the lease": it would burn an address in `next_ip`, collide in `find_ip_collision_in_network` on every re-lease, and go stale the moment nobody re-types it.
- `next_ip` excludes the DHCP pool (`dhcp_start..dhcp_end`) as an integer range, never a materialised set — a /16 pool would be 65k strings. Suggesting an address inside the pool hands out something the DHCP server will lease again.
- Bonds: members are ordered (`bond_order` on `interface` / `appliance_port`; `member_ids` IS the order, first = primary for active-backup). A HOST bond owns a device `Interface` row (`Interface.represents_bond_id`, unique FK → bond, CASCADE) — the `bond0` that carries the bond's network/IP and can be a bridge target. It is never a member of any bond, is created with the bond (always, even IP-less), renames with it, and can't be deleted on its own (409). Don't add `ip`/`network_id` columns to `Bond`; go through the device row so the IP uniqueness / next-ip / topology / export paths keep working unchanged.

## Speedtest agent (sidecar)

- The agent calls **`POST /api/sites/{site_id}/agent/report`** (writes a `SiteSpeedtest` row + optionally refreshes `Site.current_public_ip` / `public_ip_updated_at`) and **`GET /api/sites/{site_id}/speedtests`** (history, newest-first). Both routes live in `backend/routers/sites.py` and go through the same `verify_jwt` + `user_id` ownership check as every other resource — no separate "agent identity" model, no service tokens.
- Authentication: the agent reuses the **static API token** path (`ipmz_…`) any user can mint from Settings. Don't add a new auth mode for it; if you change the token format, the agent breaks silently.
- Retention is server-side and bounded: every report prunes rows older than `SPEEDTEST_RETENTION_DAYS` (30 d) for that site. Don't reintroduce client-side cleanup.
- Agent payload contract: `download_mbps` and `upload_mbps` are in **Mbit/s** (the CLI returns bytes/s — convert at the agent boundary, not in the API). `public_ip` is optional; when omitted, the API leaves the Site row untouched.

## When in doubt

- For a change that touches multiple areas, prefer ONE commit per logical concern. Easy to revert.
- If the user asks for a generic "audit", deliver a punch list grouped by severity (BLOCKER / HIGH / MEDIUM / LOW) with `file:line` references, not vague critiques.
- If a feature design implies a UX choice the user hasn't explicitly made, ASK first via a short clarifying question, then deliver the prompt.
