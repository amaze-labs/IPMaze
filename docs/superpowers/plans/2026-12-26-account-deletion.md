# Deleting your own account, without a wait — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Anyone can delete their account from Settings, after seeing what goes and after up to three separate confirmations; a shared workspace left without an admin goes with it.

**Architecture:** `backend/account_deletion.py` holds the rules: what goes, which confirmations, the deletion itself. The routes move out of `routers/users.py` into `routers/account_deletion.py`. A one-row-per-user table remembers the confirmations passed. The app adds a section and a dialog in Settings → Profile, whose steps the server decides.

**Tech Stack:** FastAPI, SQLModel, Alembic, pytest; React 19, TanStack Query, HeroUI 3, react-i18next.

**Spec:** `docs/superpowers/specs/2026-12-26-account-deletion-design.md` (#681). This plan is its first pull request. Not here: `ACCOUNT_DELETION_GRACE_DAYS`, 202, cancelling, the suspended account, the read-only workspace, the job, `active_until`, the export for every member, dates in the preview.

## Global Constraints

- Every route here is for a browser session: `require_browser_session(request, "account_delete_browser_only")`.
- Order of the confirmations: password (or username) → second factor → email code. A passkey never replaces the password or the email code.
- Email code: six digits, 15 minutes, five wrong ones and it is dead. It is sent only after the previous steps are right.
- A refusal to a signed-in user is a 403, never a 401: the app reads a 401 as signed out.
- Texts in en, it, de, fr, es, pt; error codes in all six `errors.json`.
- Invented data only in tests and docs. No attribution lines in commits. `AGENTS.md` is not ours: never add it.
- Commits: Conventional Commits, `Refs #681`. No push, no pull request.

## Review Focus

1. Identity provider account, automatic sign-in on: after the deletion the login page must not sign in again by itself, or a new empty account appears at once (Task 4).
2. Another browser of the same user is half-way through: its steps must not count for this one (Task 2).
3. The email address changes after the code was sent: the code is void (Task 2).
4. A second tab still open on the deleted account: signed out, nothing of the account left in the offline copy (Task 4).
5. A workspace whose list changed between the preview and the last click: nothing is deleted, the new list is shown and the confirmations stay valid (Tasks 3 and 4).

---

### Task 1: What goes and what stays

**Files:**
- Create: `backend/account_deletion.py`, `backend/routers/account_deletion.py`
- Modify: `backend/main.py` (include the router), `backend/models.py` (read models, next to `AccountDeleteRequest`)
- Test: `backend/tests/test_account_deletion.py`

**Interfaces:**
- Produces, in `account_deletion.py`:
  - `Step = Literal["password", "username", "code", "passkey", "email"]`
  - `@dataclass(frozen=True) WorkspaceFate(tenant: Tenant, deleted: bool, other_members: int)`
  - `workspaces_of(session: Session, user_id: UUID) -> list[WorkspaceFate]`, by tenant name
  - `required_steps(session: Session, user: User) -> list[Step]`
- Produces, in `models.py`: `AccountDeletionWorkspace(id: UUID, name: str, outcome: Literal["deleted", "kept"], other_members: int)`, `AccountDeletionPreview(workspaces: list[AccountDeletionWorkspace], steps: list[Step])`.

- [ ] **Step 1: Write the failing tests** for `GET /api/users/me/deletion`

```python
def test_the_preview_says_what_goes_and_what_stays(user_client, make_client):
    # alice alone in "solo"; admin of "team" with bob viewer; "shared" where bob is admin too
    ...
    assert [(w["name"], w["outcome"], w["other_members"]) for w in body["workspaces"]] == [
        ("shared", "kept", 1), ("solo", "deleted", 0), ("team", "deleted", 1)]

def test_a_workspace_where_i_am_not_admin_is_kept(user_client, make_client): ...  # bob's view: outcome "kept"
def test_the_preview_is_for_a_browser_session(user_client): ...  # ipmz_ token → 403 account_delete_browser_only
```

`steps`, one parametrized test on the account's state:

| Account | `steps` |
|---|---|
| password only | `["password"]` |
| TOTP on, passkeys or not | `["password", "code"]` |
| passkeys, no TOTP | `["password", "passkey"]` |
| mail configured, address confirmed (`give_email(..., confirmed=True)`) | `["password", "email"]` |
| mail configured, address not confirmed | `["password"]` |
| no `password_hash`, mail configured, any address | `["username", "email"]` |
| no `password_hash`, no mail | `["username"]` |

- [ ] **Step 2: Run** `cd backend && uv run pytest tests/test_account_deletion.py -q`. Expected: FAIL, 404.
- [ ] **Step 3: Implement.** A workspace is `deleted` when the user is an admin of it and nobody else is. `code` / `passkey` only with a `password_hash`: `mfa_enabled` → `code`, else any `UserPasskey` → `passkey`. `email` when `mailer.configured()` and `user.email` and (`email_verified_at` or no `password_hash`).
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: say what deleting an account would take with it`

---

### Task 2: The confirmations

**Files:**
- Modify: `backend/models.py`, `backend/account_deletion.py`, `backend/routers/account_deletion.py`, `backend/api_errors/auth.py`, `backend/rate_limit.py` (`_MAIL_LIMITS`), `backend/identity_proof.py` (`_check_passkey` becomes `check_passkey`, used by both)
- Create: `backend/alembic/versions/20261226_<hhmm>_<rev>_account_deletion_proof_681.py`, after `98e837ca6b82`
- Test: `backend/tests/test_account_deletion_proof.py`

**Interfaces:**
- Consumes: `required_steps`, `Step`.
- Produces:
  - table `account_deletion_proof` (`AccountDeletionProof`): `user_id` PK, FK user CASCADE; `jti` str 64; `factor_passed`, `email_passed` bool; `email_code_hash` str 64 NULL; `email_address` str `EMAIL_MAX` NULL; `email_tries` int, 0; `expires_at` `UtcDateTime`. The row existing means the first step is passed.
  - `AccountDeletionStep` (body): `password`, `username`, `code`, `passkey: PasskeyCredential`, `email_code`, all optional, `send_email: bool = False`; exactly one is given, else 422. Limits as in `IdentityProof`; `email_code` is `^\d{6}$`.
  - `AccountDeletionProgress` (answer): `next: Optional[Step]`, `email_sent: Optional[bool]` (None: nothing to send).
  - `take_step(request, response, background, session, user, body) -> AccountDeletionProgress`; the route commits
  - `missing_step(request, session, user) -> Optional[Step]`: None when everything required now is passed, in this session
  - in `conftest.py`: `prove_deletion(client, password=PASSWORD) -> None` and `delete_account(client, workspace_ids=(), password=PASSWORD) -> Response`, for password-only accounts

New error codes, all in the six `errors.json`:

| Code | Status | English |
|---|---|---|
| `account_deletion_proof_required` | 403 | `Confirm it's you before deleting the account (missing: {step})` |
| `account_deletion_username_mismatch` | 403 | `That isn't your username` |
| `account_deletion_email_code_invalid` | 403 | `Wrong code` |
| `account_deletion_email_code_spent` | 403 | `That code is no longer valid. Send a new one.` |

- [ ] **Step 1: Write the failing tests** for `POST /api/users/me/deletion/proof`

```python
def test_the_steps_go_in_order(...):          # TOTP + email account
    assert post(password=PASSWORD) == {"next": "code", "email_sent": None}
    assert outbox == []                       # nothing sent before the code is right
    assert post(code=totp()) == {"next": "email", "email_sent": True}
    assert post(email_code=code_in(outbox[0])) == {"next": None, "email_sent": None}

def test_a_step_out_of_order_is_refused(...): # email_code first → 403, params {"step": "password"}
def test_a_wrong_password_spends_nothing(...):          # 403 current_password_incorrect, no row
def test_a_code_works_once(...):                        # the same TOTP after starting over → 403 mfa_invalid_code
def test_a_recovery_code_does_for_the_second_step(...): # for a "code" and for a "passkey" account
def test_a_passkey_is_not_taken_when_the_code_is_due(...)   # 403 proof_required, step "code"
def test_a_passkey_only_account_uses_it_as_the_second_step(...)  # SoftAuthenticator
def test_the_username_must_match_exactly(...)           # no password_hash; "Alice" for "alice" → 403
def test_five_wrong_email_codes_kill_it(...):
    # 5 × account_deletion_email_code_invalid, then the RIGHT one → account_deletion_email_code_spent;
    # send_email=True → a new code, which works
def test_an_expired_proof_starts_over(...)              # expires_at in the past → step "password"
def test_another_session_of_the_same_user_starts_over(...)       # Review Focus 2
def test_a_changed_address_voids_the_email_step(...)    # Review Focus 3; both before and after it was passed
def test_over_the_mail_budget_the_step_stays(...)       # email_sent False, next "email"
def test_wrong_passwords_are_limited(...)               # RATE_LIMIT_ENABLED: the 11th → 429
def test_the_code_is_not_stored_in_clear(...)
```

- [ ] **Step 2: Run** `uv run pytest tests/test_account_deletion_proof.py -q`. Expected: FAIL, 404 / 405.
- [ ] **Step 3: Write the model and the migration** (`uv run alembic revision --autogenerate`, then only this table in it). Run `uv run alembic upgrade head && uv run alembic check`. Expected: `No new upgrade operations detected.`
- [ ] **Step 4: Implement `take_step`.**
  - `password` / `username` are accepted at any time and start over. Any other one must be the one due.
  - Password: `account_reauth_limiter`, key `reauth:{user.id}`, then `verify_password`, then `hold_while_signed_in`, then again that `password_hash` didn't change. The other steps: `throttle_proofs`; second factor through `spend_code` / `check_passkey` (that one commits), then `hold_while_signed_in`.
  - Every step passed moves `expires_at` to 15 minutes from now, and so does sending a code.
  - The code: `secrets.randbelow(10**6)`, six digits. Stored: HMAC-SHA256 with `SECRET_KEY` over `account-deletion:{user_id}:{jti}:{code}`; compared with `hmac.compare_digest`. A wrong one is counted and committed BEFORE the error is raised.
  - A row of another `jti` or past `expires_at` counts as none. `email_passed` and the code count only while `email_address == user.email`.
  - Mail: `mail_allowed("deletion", user.email)`, budget recipient 5 and instance 100 per hour, sent in the background. Subject `Your code to delete your IPMaze account`; text:

```
Hi {username},

{code} is the code to delete your IPMaze account. It works for 15 minutes.

If it wasn't you, don't share it and change your password: somebody is
signed in to your account.
```

  For an account without a password the last paragraph ends `… don't share it: somebody is signed in to your account.`
- [ ] **Step 5: Run** the file, then `uv run pytest tests/test_identity_proof.py tests/test_passkey_manage.py tests/test_openapi.py -q`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: confirm an account deletion in separate steps`

---

### Task 3: The deletion

**Files:**
- Modify: `backend/account_deletion.py`, `backend/routers/account_deletion.py`, `backend/routers/users.py` (`delete_me` goes, with the imports only it used), `backend/models.py` (`AccountDeleteRequest` → `AccountDeletionRequest(workspace_ids: list[UUID] = [])`), `backend/api_errors/tenants.py`, the six `errors.json`
- Docs: `docs/authentication.md:265-271`, `backend/llms.txt`, `backend/CLAUDE.md` (a bullet with the rules of this plan)
- Test: `backend/tests/test_account_deletion.py`; delete `test_account_delete_last_admin.py`, moving its manager/viewer and "leaving keeps the last admin" tests here; use `delete_account` in `test_account_reauth.py`, `test_account_delete_keeps_workspace_rows.py`, `test_identity_audit.py`, `test_invitations_accept.py`, `test_pages.py`, `test_passkey_config.py`, `test_email_unique.py`, `test_concurrent_writes.py`

**Interfaces:**
- Consumes: `workspaces_of`, `missing_step`, `delete_account` (conftest).
- Produces:
  - `hold_account(request: Request, session: Session, user: User) -> list[WorkspaceFate]`
  - `delete_user(session: Session, user: User, fates: list[WorkspaceFate]) -> None`, no commit, no request: the second pull request's job calls it too
  - error `account_deletion_changed`, 409, `Your workspaces changed meanwhile. Check the list again.`; `account_delete_last_admin` is removed everywhere

- [ ] **Step 1: Write the failing tests**

```python
def test_a_workspace_without_another_admin_goes_with_the_account(...):
    # "team": bob viewer, a site in it
    assert delete_account(user_client, [team]).status_code == 200
    assert bob.get("/api/tenants").json() == []   # and no Site row of it left
def test_a_workspace_with_another_admin_stays(...)      # with alice's rows, user_id NULL
def test_without_the_proof_nothing_goes(...)
    # None, {}, {"password": PASSWORD}: 403 account_deletion_proof_required, account still there
def test_a_factor_added_after_the_proof_is_asked_for(...)    # 403, step "code"
def test_a_list_that_is_not_the_current_one_deletes_nothing(...):    # Review Focus 5
    # too few and too many ids → 409 account_deletion_changed; then the right list, same proof → 200
def test_the_session_ends_with_the_account(...)
    # the answer expires ACCESS_TOKEN_COOKIE; the old cookie sent again → 401
def test_the_deletion_is_audited_with_its_workspaces(...)
    # user.delete, tenant_id None, metadata {"workspaces": [{"id": team, "name": "team"}]}
```

  In `test_concurrent_writes.py`, `test_the_last_two_admins_cannot_both_go[account]`: `prove_deletion(alice)` before `_while_another_writes`, then the DELETE with `workspace_ids: []`. Still a 409, and the workspace still has its admin.
- [ ] **Step 2: Run** `uv run pytest tests/test_account_deletion.py tests/test_concurrent_writes.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.** `hold_account`, in this order:
  1. `lock_rows` on the tenants the user is an admin of;
  2. `lock_row(session, User, user.id)` WITHOUT `key_share`: on PostgreSQL it also keeps a new membership from being added under us;
  3. `hold_while_signed_in`, then `workspaces_of` again: the admin workspaces must be the ones held, else `account_deletion_changed`.

  The route then asks `missing_step` and compares the ids. `delete_user`: for each deleted tenant `hold_wifi_links(tenant_id=…)` and `session.delete`; then what `delete_me` does today from `hold_wifi_links(user_id=…)` on, `OWNED_MODELS` included. The names go in the account's own event because a workspace's log is deleted with it. The route clears the cookie with `clear_security_cookie`.
- [ ] **Step 4: Update the docs.** `docs/authentication.md`: the steps, what goes and what stays, that an address the user can edit proves less with `OIDC_PROFILE_EDITING_ENABLED=true`, that the provider's account remains.
- [ ] **Step 5: Run** `uv run pytest -n auto -q`. Expected: all PASS. `grep -rn account_delete_last_admin backend frontend/src` finds nothing.
- [ ] **Step 6: Commit** `feat: delete the workspaces left without an admin with the account`

---

### Task 4: The app

**Files:**
- Create: `frontend/src/api/endpoints/accountDeletion.ts`, `frontend/src/lib/downloadExport.ts`, `frontend/src/components/settings/DeleteAccountSection.tsx`, `frontend/src/components/settings/DeleteAccountDialog.tsx`
- Modify: `SettingsModal.tsx` (section last in the `profile` panel; its export uses the helper), `TenantBackupSection.tsx` (the helper), `auth/AuthContext.tsx`, `api/offlineCache.ts` (`NEVER`: add `deletion`), `scripts/check-offline-fill.mjs` (`NOT_FILLED`), `i18n/locales/*/settings.json`, `frontend/CLAUDE.md` if it lists the Settings sections

**Interfaces:**
- Consumes: the three routes of Tasks 1–3.
- Produces:
  - `getAccountDeletion(): Promise<AccountDeletionPreview>`, `proveAccountDeletion(step): Promise<{ next: Step | null; email_sent: boolean | null }>`, `deleteAccount(workspaceIds: string[]): Promise<void>`
  - `downloadExport(tenant: string | null, name?: string): Promise<void>`, file names as they are today
  - `AuthContext.accountDeleted(): Promise<void>`: sets `OIDC_AUTOLOGIN_FLAG`, then `endSession()`; it never calls `/api/logout`

- [ ] **Step 1: Endpoints, helper, context.** Run `npm run typecheck`. Expected: no errors.
- [ ] **Step 2: The section**, for every account: title "Delete account", one line, a `danger-soft` button that opens the dialog.
- [ ] **Step 3: The dialog.** The preview is read each time it opens, never from the cache.
  - First screen: *What will be deleted* (Personal always first, then the workspaces, "N other people lose access"), *What stays*, an *Export* button on each deleted one, the notes below, the checkbox "I understand what will be deleted", then *Continue*.
  - Notes, each only when true: `This can't be undone.` always; a workspace with other members goes → `To keep a workspace, make another member an admin first.`; other people lose access → `They lose it at once, and nobody tells them.`; `!config.registration_enabled` in local mode → `Registration is closed here: you can't create the account again yourself.`; `config.mode === "oidc"` → `Your account at the identity provider stays. Signing in again makes a new, empty one here.`
  - Then one screen per entry of `steps`, header "Step 1 of 3" counting only those; one field per screen. The passkey screen has "Use a recovery code instead". The email screen names the address and has "Send again"; `email_sent: false` shows `The code couldn't be sent. Try again later.`
  - The last screen's button is *Delete account*, `danger`: it sends the step, then the deletion. The others say *Continue*.
  - 409 `account_deletion_changed`: back to the first screen with the new list, the checkbox off; confirming it again goes straight to the deletion, not through the steps. 403 `account_deletion_proof_required`: to the step it names, or to the first when time ran out.
  - Success: `accountDeleted()`, then a toast "Account deleted".
- [ ] **Step 4: Texts** in the six languages, by the glossary of `src/i18n/README.md`.
- [ ] **Step 5: Run** `npm run typecheck && npm run build`. Expected: both pass, the i18n and offline checks included.
- [ ] **Step 6: Walk through it in a browser** on a fresh database, light and dark, 390 px and 1440 px: password only; password + TOTP; password + TOTP + email (a local SMTP catcher); a workspace that goes and one that stays; a wrong code at every step; the list changed from another browser before the last click; a second tab open, which must end signed out with `caches` empty (Review Focus 4); the identity-provider path with `config` answered by a stub, which must stay on the login page (Review Focus 1).
- [ ] **Step 7: Commit** `feat: delete your account from Settings`

---

### Before the pull request

- [ ] `cd backend && uv sync --locked && uv run pytest -n auto -q && uv run alembic check`
- [ ] The `API contract` job's command from `verify-backend.yml`, on SQLite and on a throwaway PostgreSQL container.
- [ ] Two admins of one workspace deleting their accounts at the same moment, against that PostgreSQL, by a script outside the repository: one 200, one 409, the workspace still has its admin, no deadlock in the log.
- [ ] `cd frontend && npm ci && npm run typecheck && npm run build`
- [ ] `git diff origin/main --stat`: no `AGENTS.md`, nothing personal.
- [ ] The description says `Refs #681`, not `Closes`: the second pull request closes it. It tells whoever calls `DELETE /api/users/me` that a password in the body is no longer enough.
