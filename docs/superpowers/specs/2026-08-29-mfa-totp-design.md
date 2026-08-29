# MFA for local users — TOTP + recovery codes

**Status:** approved design (2026-08-29). Scope: local-auth users only.

## Goal

Let a local user (one with a `password_hash`) protect their account with a
second factor. After enrolment, password login is followed by a second
step that accepts either a 6-digit TOTP code from an authenticator app or
a one-time recovery code. Enrolment, disabling and recovery-code rotation
happen in Settings → Account.

## Non-goals (deliberate)

- **No "remember this browser"** skip window. Can be added later.
- **No admin-forced MFA.** There is no admin role; MFA is per-user opt-in.
- **No passkeys / WebAuthn.**
- **`ipmz_` static API tokens bypass MFA** — they exist for scripts and the
  speedtest agent and never carry a session. Documented in README.
- **OIDC users are untouched.** The IdP owns MFA in `AUTH_MODE=oidc`; every
  MFA endpoint answers 403 there, and 403 for OIDC-provisioned users
  (`password_hash IS NULL`) in local mode.

## Data model

New columns on `user` (one Alembic migration, batch mode):

| column | type | notes |
|---|---|---|
| `mfa_secret` | str(64) nullable | base32 TOTP secret, 160 bit. **Cleartext**, same posture as `api_token`: encrypting it under `SECRET_KEY` would turn a key rotation into a lockout of every enrolled user. Present-but-`mfa_enabled=false` = enrolment pending. |
| `mfa_enabled` | bool, NOT NULL, server_default false | the switch the login flow reads |
| `mfa_enabled_at` | UtcDateTime nullable | shown in Settings |
| `mfa_recovery_codes` | text nullable | JSON list of SHA-256 hex digests of the unused codes |
| `mfa_last_used_step` | int nullable | replay guard: the TOTP time-step of the last accepted code |

`UserRead` gains `mfa_enabled: bool`. **`verify_jwt`'s return shape is
unchanged** (CLAUDE.md contract).

Dependency: `pyotp>=2.9` (backend). The frontend already has `qrcode.react`.

## Codes

- **TOTP**: RFC 6238, SHA-1, 6 digits, 30 s step (what every authenticator
  app defaults to). Verified with `valid_window=1` (accepts the previous
  and next step for clock skew). A code whose step is `<=
  mfa_last_used_step` is rejected — each code works once.
- **Recovery codes**: 10 codes, `xxxxx-xxxxx`, alphabet
  `abcdefghjkmnpqrstuvwxyz23456789` (no 0/O/1/I/L) → 50 bits each.
  Stored as SHA-256 digests (high entropy ⇒ a fast hash is fine; argon2
  would make each login try ten slow hashes). Input is normalised
  (trim, lowercase, dashes stripped) and compared with
  `hmac.compare_digest` against every stored digest. A used code is removed.
- The login verifier tells the two apart by shape: `^\d{6}$` → TOTP,
  otherwise recovery code.

## Enrolment API — `backend/routers/mfa.py`

All routes require a **cookie session** (`get_context` with a real user);
`ipmz_` tokens are refused for these (403) — a leaked script token must
not be able to change the second factor. All 403 in OIDC mode / for OIDC
users. Bodies are typed Pydantic models.

| route | body | behaviour |
|---|---|---|
| `GET /api/users/me/mfa` | — | `{enabled, enabled_at, recovery_codes_remaining}` |
| `POST /api/users/me/mfa/setup` | `{password}` | 409 if already enabled. Re-checks the password (a hijacked session can't enrol its own authenticator). Generates a fresh secret, stores it with `mfa_enabled=false`, returns `{secret, otpauth_uri}`. `otpauth_uri` = `pyotp.totp.TOTP(secret).provisioning_uri(name=username, issuer_name="IPMaze")`. Calling it again replaces the pending secret. |
| `POST /api/users/me/mfa/enable` | `{code}` | 409 if already enabled, 400 if no pending secret. Verifies the TOTP against the pending secret (window 1). On success: `mfa_enabled=true`, `mfa_enabled_at=now`, `mfa_last_used_step=<step of this code>`, 10 recovery codes generated (digests stored) and **returned once** as `{recovery_codes: [...]}`. Bumps `session_version` and re-issues the caller's cookie (same pattern as `change_my_password`) so sessions opened before MFA are dropped. Audit `auth.mfa.enabled`. |
| `POST /api/users/me/mfa/disable` | `{password, code}` | 404-ish 409 if not enabled. Password + a valid TOTP **or** recovery code. Clears all five columns. Audit `auth.mfa.disabled`. |
| `POST /api/users/me/mfa/recovery-codes` | `{code}` | TOTP only (a recovery code can't mint more recovery codes). Replaces the set, returns the new 10. Audit `auth.mfa.recovery_codes_regenerated`. |

Rate limit: `mfa_manage_limiter` 10/min per user id on setup/enable/
disable/recovery-codes (wrong-code guessing against a live session).

## Login flow

`POST /api/login` (users.py) — after the password check succeeds:

- `mfa_enabled == false` → unchanged: session cookie, `auth.login.success`.
- `mfa_enabled == true` → **no session cookie**. Sets the `mfa_pending`
  cookie and returns `200 {"detail": "MFA required", "mfa_required": true}`.
  Audit `auth.login.mfa_pending`. Rate limits for `/api/login` apply as
  today.

`mfa_pending` cookie: HttpOnly, Secure/SameSite as the session cookie,
**`Path=/api/login`** (only ever sent to `/api/login` and `/api/login/mfa`),
`Max-Age=300`. Value: JWT `{user_id, sv, purpose: "mfa", exp: now+300s}`
signed with `SECRET_KEY`. It is *not* a session: `verify_jwt` never
accepts it (wrong claims — no `username`, and `purpose` is checked).

`POST /api/login/mfa` `{code}` (mfa.py):

1. Rate limit: `mfa_login_limiter` 5/min per client IP **and** 5/min per
   pending user id (`enforce(...)` as in `/api/login`).
2. Read `mfa_pending`; 401 `"MFA challenge expired — sign in again"` when
   missing, expired, bad signature, `purpose != "mfa"`, unknown user,
   `sv` mismatch, or the user no longer has MFA enabled.
3. Verify: 6 digits → TOTP with replay guard; else recovery code
   (consumed on success). Failure → 401 `"Invalid code"`, audit
   `auth.login.mfa_failed` (actor = the user), cookie **kept** so the
   user can retry within the 5-minute window.
4. Success → mint the real session (`create_access_token` with
   `user_id/username/sv`), `set_access_token_cookie`, delete
   `mfa_pending` (same path), audit `auth.login.success` with
   `metadata.mfa = "totp" | "recovery_code"`, return
   `{"detail": "Logged in successfully", "username", "recovery_codes_remaining"}`
   (`null` for TOTP).

Why a cookie and not a body token: the SPA never holds an auth-ish
credential in JS, consistent with "the HttpOnly cookie is the only channel
for the JWT session"; the narrow `Path` keeps it off every other request.

## Frontend

- `api/endpoints/mfa.ts`: `getMfaStatus`, `setupMfa`, `enableMfa`,
  `disableMfa`, `regenerateRecoveryCodes`, `verifyMfaLogin`. Zod-parsed.
- `AuthContext`: `login()` returns `Promise<{ mfaRequired: boolean }>`
  (calls `refresh()` only when a session was established); new
  `verifyMfa(code)` → `POST /api/login/mfa` then `refresh()`.
- `LoginPage`: when `mfaRequired`, the card swaps to step 2: a single
  6-digit input (`inputMode="numeric"`, `autoComplete="one-time-code"`,
  `autoFocus`), "Use a recovery code instead" toggles the input to free
  text, "Back to sign in" returns to step 1. 401 → "Invalid code"; the
  expired-challenge 401 → message + back to step 1.
- Settings → Account: a **Two-factor authentication** section right after
  *Change password*, local mode only, rendered by
  `components/settings/MfaSection.tsx` (SettingsModal is already 1,500
  lines). States:
  - *Off*: one-line explainer + **Set up** → `MfaSetupModal`:
    1. password → `setup`;
    2. QR (`QRCodeSVG` of `otpauth_uri`) + "can't scan? key: …" + 6-digit
       input → `enable`;
    3. the 10 recovery codes in a mono grid with **Copy** and
       **Download .txt** (blob link in the SPA is fine), and an
       "I've saved my recovery codes" button that closes the modal.
       Closing early is allowed but warned (codes are shown once).
  - *On*: "Enabled since <date>", "<n> of 10 recovery codes left" (warning
    colour at ≤ 2), **Regenerate recovery codes** (asks for a TOTP code,
    then shows the new set in the same step-3 view) and **Turn off**
    (asks password + code; ConfirmDialog-style).
- `UserSchema` gains `mfa_enabled`.

## Security notes

- Password re-auth on setup and disable; TOTP-only for regenerating codes.
- Replay guard on TOTP; single-use recovery codes; constant-time compares.
- Pending challenge is short-lived, purpose-bound, path-scoped, and can't
  be used as a session.
- Enabling MFA invalidates other sessions (session_version bump).
- Both MFA verifiers are rate-limited; login limits still apply upstream.
- Audit trail: `auth.login.mfa_pending`, `auth.login.mfa_failed`,
  `auth.login.success{mfa}`, `auth.mfa.enabled`, `auth.mfa.disabled`,
  `auth.mfa.recovery_codes_regenerated`.

## Testing (backend/tests/test_mfa.py, TDD)

- status is off by default; setup needs the right password; enable with a
  wrong code fails and leaves MFA off; enable with the right code turns it
  on and returns 10 codes; setup after enable is 409.
- login with MFA on: no `access_token` cookie, `mfa_required: true`,
  `mfa_pending` cookie present; `/api/users/me` is 401 at that point.
- `/api/login/mfa`: correct TOTP → session; same code again (new login)
  → 401 (replay); wrong code → 401 and the challenge survives; recovery
  code works once and decrements the count; expired/missing cookie → 401.
- other sessions are dropped when MFA is enabled (sv bump) while the
  enabling session keeps working.
- disable needs password + code; afterwards login is single-step again.
- regenerate needs a TOTP code and a recovery code is refused.
- OIDC mode → 403 on every MFA route; an `ipmz_` token → 403 on the
  management routes and is unaffected on ordinary routes.
- rate limit: 6th wrong code within a minute → 429 (limiter enabled via
  monkeypatch for that test).

Time control: tests generate codes with `pyotp.TOTP(secret).at(t)` and
freeze `time.time` via monkeypatch in `backend/mfa.py` (a module-level
`_now()` hook) so replay and skew cases are deterministic.

## Docs

- README: Authentication → "Two-factor authentication (local mode)"
  paragraph; note that `ipmz_` tokens bypass it. No new env vars.
- CLAUDE.md Auth contract: the two-step login, the `mfa_pending` cookie,
  and "don't accept `mfa_pending` anywhere but `/api/login/mfa`".

## Commits (on `main`, one per concern, never pushed)

1. `feat(api): MFA schema, pyotp, and code helpers` — migration, model
   columns, `backend/mfa.py` with unit tests.
2. `feat(api): MFA enrolment endpoints` — routers/mfa.py management
   routes + tests.
3. `feat(api): two-step login for MFA users` — `/api/login` branch,
   `/api/login/mfa`, pending cookie, rate limits, audit + tests.
4. `feat(frontend): MFA enrolment in Settings and the login code step`.
5. `docs: document MFA` — README + CLAUDE.md.
