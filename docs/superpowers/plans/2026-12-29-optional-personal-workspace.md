# Optional personal workspace Implementation Plan

**Goal:** An account may have no personal workspace, and a new one chooses between Personal, a tenant, and waiting for an invitation at its first sign-in.

**Architecture:** One nullable column on `user` records the choice; one helper turns it into "does Personal exist", from the column and the data. `get_context` refuses a personal scope that doesn't exist, except on the site agents' routes. The frontend reads two booleans from `/api/users/me` and never derives the rule itself.

**Tech Stack:** FastAPI, SQLModel, Alembic (SQLite and PostgreSQL), React, HeroUI 3, i18next.

**Spec:** issue #735

## Global Constraints

- Branch `feat/optional-personal`, pushed empty before the first commit. Commits `… (#735)`; PR title is a Conventional Commit, body `Closes #735`.
- The rule, in one place only: Personal exists unless `personal_workspace is False`, and always while it holds data. An account with neither Personal nor a tenant is valid.
- `NULL` = not chosen yet; the API works as today. Only accounts created after the migration can have it.
- The `409` code is `personal_workspace_missing`, text: `You have no personal workspace: create one, or name a tenant with the X-Tenant-ID header`.
- `POST /api/personal` and `POST /api/personal/close` answer `200`: they change a state of the account and create no row.
- `DELETE /api/personal` keeps its meaning: it wipes the data, nothing else.
- Every new string in the nine languages: de, en, es, fr, it, ja, pt, ru, zh-Hans.
- Invented data only (`alice`, `Acme Labs`) in tests, examples and screenshots.

## Review Focus

1. A tenant deleted by its admin while someone else had it as their only one: that person sees the waiting page, not an error, without signing in again (Task 5).
2. An agent with a personal key reporting for a site that moved with a conversion: `200`, not `409` (Task 3).
3. Two tabs on the choice page, both confirming: the second gets a clear state, never two tenants (Task 5).
4. A person whose last open tenant starts requiring two-factor: the explanation page, not a blank or endless loading (Task 4).
5. An older frontend still open in a tab after the update: `hide_personal_workspace` is still in the answer, so it doesn't break (Task 2).

---

### Task 1: The state and the rule

**Files:**
- Modify: `backend/models.py:804-830` (`User`)
- Create: `backend/alembic/versions/<date>_<rev>_optional_personal_workspace.py`
- Modify: `backend/routers/_personal.py`
- Test: `backend/tests/test_optional_personal.py`, `backend/tests/test_migrations.py` (or the file that holds the data-migration tests)

**Interfaces:**
- Produces: `User.personal_workspace: Optional[bool]` (default `None`); `personal_workspace_exists(session: Session, user: User) -> bool`; `needs_workspace_choice(session: Session, user: User) -> bool`.

- [ ] **Step 1: Write the failing tests**

```python
def test_exists_when_the_state_says_so(...):         # True, in a tenant, empty -> True
def test_exists_until_chosen(...):                   # None -> True
def test_no_workspace_at_all(...):                   # False, no membership, empty -> False
def test_exists_while_it_holds_data(...):            # False, in a tenant, one site -> True
def test_absent(...):                                # False, in a tenant, empty -> False
def test_choice_needed_only_for_a_fresh_account(...):
    # None + no membership + empty -> True; None + a site -> False; True -> False
def test_migration_keeps_existing_accounts(...):
    # before: shown -> True; hidden and in a tenant -> False; hidden, in none -> True
```

- [ ] **Step 2:** `cd backend && uv run pytest tests/test_optional_personal.py -v`. Expected: FAIL (no such column).
- [ ] **Step 3:** Add the column (nullable, no server default) and the migration: every existing row to true, then false where `hide_personal_workspace` and the account has a membership. `hide_personal_workspace` stays in the table, unused.
- [ ] **Step 4:** Write the two helpers. `personal_workspace_exists` answers from the column when it is true or null, with no query; else `not personal_workspace_is_empty`.
- [ ] **Step 5:** Tests pass, and `uv run alembic check` reports no drift. Commit `feat: record whether an account has a personal workspace (#735)`.

### Task 2: What changes the state

**Files:**
- Modify: `backend/routers/workspace.py:53,131,204`, `backend/routers/tenants.py:150`, `backend/routers/invitations.py:97-130`, `backend/routers/users.py:130-157,491-520`, `backend/models.py` (`UserRead`, `UserUpdate`), `backend/api_errors/tenants.py`, `backend/api_errors/auth.py`
- Test: `backend/tests/test_optional_personal.py`; replace `backend/tests/test_hide_personal.py`

**Interfaces:**
- Consumes: Task 1.
- Produces: `POST /api/personal -> UserRead`, `POST /api/personal/close -> UserRead`; `UserRead.personal_workspace: bool`, `UserRead.needs_workspace_choice: bool`; `UserRead.hide_personal_workspace = not personal_workspace` (deprecated).

- [ ] **Step 1: Write the failing tests**

```python
def test_convert_to_tenant_removes_personal(api):
    # after convert: personal_workspace is False, default_tenant_id == the new tenant
def test_convert_an_empty_fresh_account(api):        # the choice page's "tenant": same result, choice no longer needed
def test_convert_back_brings_personal_back(api):     # True, default_tenant_id is None
def test_create_tenant_keeps_personal(api):          # None -> True: POST /api/tenants is not the choice
def test_create_tenant_leaves_an_absent_personal_absent(api):
def test_register_from_a_link_has_no_personal(...):  # False, default tenant = the inviting one
def test_a_fresh_account_accepting_in_app(...):      # None -> False, default tenant set
def test_an_existing_account_accepting(...):         # True stays True, default tenant untouched
def test_leaving_the_last_tenant(...):               # stays False, default_tenant_id None; same when removed, or the tenant is deleted
def test_create_tenant_without_a_workspace(api):     # False, in no tenant -> stays False, default tenant = the new one
def test_open(api):                                  # POST /api/personal -> 200, True; twice -> 200, no change
def test_close(api):                                 # 200, False
def test_close_refused_when_not_empty(api):          # 409 personal_workspace_not_empty
def test_close_without_a_tenant(api):                # 200, False, choice no longer needed: this is "skip"
def test_convert_without_personal(api):              # 409 personal_workspace_missing
def test_no_personal_default_when_absent(api):       # PUT default_tenant_id=null -> 409 personal_workspace_missing
```

- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. Each state change is in the same transaction as the event that causes it. `close` moves the default to the oldest membership when there is none.
- [ ] **Step 4:** Remove `hide_personal_workspace` from `UserUpdate` with its checks; drop the error codes nothing raises any more. Both new routes leave an audit entry like the conversions do.
- [ ] **Step 5:** Tests pass, `uv run pytest -n auto` too. Commit `feat: open and remove the personal workspace (#735)`.

### Task 3: The API refuses an absent Personal

**Files:**
- Modify: `backend/dependencies.py:995`, `backend/api_errors/auth.py`, the declared responses of the routes where `tests/contract_guard.py` asks for the `409`
- Test: `backend/tests/test_optional_personal.py`; the existing tests that convert to a tenant and then go on without the header (`git grep -l convert-to-tenant backend/tests`)

**Interfaces:**
- Consumes: `personal_workspace_exists`.
- Produces: `SITE_OWNED_ROUTES: frozenset[tuple[str, str]]` in `backend/dependencies.py`, the three agent routes as (method, route path).

- [ ] **Step 1: Write the failing tests**

```python
def test_no_header_without_personal_is_409(api):     # GET /api/sites, POST /api/sites, GET /api/export
def test_same_with_a_personal_api_key(...):          # ipmz_ key -> 409; with X-Tenant-ID -> 200
def test_a_tenant_key_needs_no_header(...):          # ipmzt_ -> 200
def test_agents_keep_working(...):                   # the three routes, ipmz_ key, no header, site now in the tenant -> 200
def test_agent_of_a_stranger_still_refused(...):     # same routes, a site of another tenant -> 404, as today
def test_account_routes_need_no_workspace(api):      # /api/users/me, /api/tenants, /api/invitations, MFA, own API keys -> 200, for someone with no workspace too
def test_site_owned_routes_exist(app):               # every entry matches a real route
```

- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Check in `get_context`, in the branch where `x_tenant_id is None`, after the credential is resolved and before the context is built. The route comes from `request.scope["route"].path`. Read the user row only here, never for a request with the header.
- [ ] **Step 4:** Fix the existing tests by sending the header, not by weakening the rule. `uv run pytest -n auto` passes. Commit `feat: refuse a personal request when there is no personal workspace (#735)`.

### Task 4: Settings, switcher and convert dialog

**Files:**
- Modify: `frontend/src/api/schemas.ts:364`, `api/endpoints/{users,workspace}.ts`, `auth/TenantContext.tsx`, `components/layout/TenantSwitcher.tsx:144`, `components/layout/ConvertToTenantModal.tsx`, `SettingsModal.tsx:325-380,874-930,1172,1248,1271`, `pages/WorkspaceSettingsPage.tsx:287`, `locales/*/{settings,layout,errors}.json`
- Create: `frontend/src/components/auth/TwoFactorNeeded.tsx`

**Interfaces:**
- Consumes: `personal_workspace`, `POST /api/personal`, `POST /api/personal/close`.
- Produces: `openPersonalWorkspace(): Promise<User>`, `closePersonalWorkspace(): Promise<User>`; `TenantContext.hasPersonal: boolean` (replaces `personalHidden`), `TenantContext.lockedOut: boolean` (no Personal, at least one tenant, all of them `mfa_blocked`).

- [ ] **Step 1:** Replace `personalHidden` with `hasPersonal`, everywhere. No request leaves without `X-Tenant-ID` while it is false.
- [ ] **Step 2:** Settings: with Personal, "Remove personal workspace" (off when it holds data, saying why); without, "Create personal workspace", here and in the workspace switcher next to "Create tenant".
- [ ] **Step 3:** Convert dialog, one more line: `Your personal workspace goes away. Scripts that use your own API keys must then send X-Tenant-ID.` A refusal shows the server's `detail` inside the dialog, however many lines it has.
- [ ] **Step 4:** `lockedOut` renders `TwoFactorNeeded` in `AuthShell`: which workspace asks for it, "Set up two-factor" (the existing setup), "Sign out".
- [ ] **Step 5:** `npm run typecheck && npm run build`, then a walk-through in the browser, dark and light, 1440 and 390 px: convert, remove, open, the two-factor page. Commit `feat: open or remove the personal workspace in Settings (#735)`.

### Task 5: The choice at the first sign-in

**Files:**
- Create: `frontend/src/components/auth/WorkspaceChoice.tsx`, `frontend/src/components/auth/WaitingForInvitation.tsx`
- Modify: `frontend/src/auth/ProtectedRoute.tsx` (after the `RequireEmail` line), `locales/*/auth.json`

**Interfaces:**
- Consumes: `needs_workspace_choice`, `hasPersonal`, `convertPersonalToTenant`, the tenant creation, `openPersonalWorkspace`, `closePersonalWorkspace`, the invitations endpoints.
- Produces: `<WorkspaceChoice />`, shown instead of the app while `user.needs_workspace_choice`; `<WaitingForInvitation />`, shown instead of the app when there is no Personal and no tenant.

Copy, exact:

| | Personal | Tenant |
|---|---|---|
| Tag | For home | For business |
| Heading | Keep track of your own network | Run your company's network together |
| + | Your home network or homelab: Everything in one place, only you see it | Built for a team: Invite colleagues as admin, manager or viewer |
| + | Nothing to manage: No members, no roles | Know who changed what: Audit log of every change to the workspace |
| + | Your own API keys: For your scripts and integrations | Enforce two-factor: Require it from every member |
| + | | API keys owned by the company: They keep working when someone leaves |
| − | Can't be shared | You won't have a personal workspace |
| − | No audit log or two-factor policy | |
| Button | Create my personal workspace | Create the tenant |

Title `What will you use IPMaze for?`, below it `You can switch later and keep your data.` The tenant card has the field `Company or team name`, required. Under the button: `Waiting for an invitation?` and the link `Skip this for now`.

Waiting page: title `Waiting for an invitation`, below it `You are signed in, with no workspace yet.` Field `Give your username to whoever invites you`, with `Copy`. Text `The invitation will appear on this page. Were you invited by email? Open the link in that message.` Button `Start on my own instead`; links `Account settings`, `Sign out`.

- [ ] **Step 1:** Build the page: a fieldset with two radio inputs (`name="workspace-kind"`, values `personal` and `tenant`), each inside its card's label; the tenant card wider and in the accent colour; one column under 768 px. Nothing is selected at first and the button, `Continue`, is off.
- [ ] **Step 2:** Tenant calls `convertPersonalToTenant({name})`, or the plain tenant creation when there is no Personal; Personal calls `openPersonalWorkspace()`; then refresh the user and enter that workspace. A refusal stays on the page with the server's `detail`, and the other card still works.
- [ ] **Step 3:** The button is off while a request runs. Before sending, re-read the user: if the choice was made in another tab, go straight into the app.
- [ ] **Step 4:** Pending invitations above the cards, with accept and decline. Accepting one ends the choice.
- [ ] **Step 5:** "Skip this for now" calls `closePersonalWorkspace()` and shows the waiting page. It reads the invitations again when the window gets the focus and once a minute while visible; accepting one enters that tenant. "Start on my own instead" shows the two cards.
- [ ] **Step 6:** `npm run typecheck && npm run build`; walk through a password account, skipping and being invited by username, leaving the last tenant, an OIDC account, an invitation link (page never shown), an existing account (never shown), the keyboard alone, 390 px. Commit `feat: choose Personal, a tenant or neither at the first sign-in (#735)`.

### Task 6: Documentation

**Files:**
- Modify: `docs/authentication.md:344-379,452-476,544`, `docs/api.md:104,190-200,701,716`, `backend/llms.txt`, `backend/CLAUDE.md:41`, `frontend/CLAUDE.md:49`, `integrations/position/README.md` and `integrations/speedtest/README.md` (token section)

- [ ] **Step 1:** Rewrite "Every account has a personal workspace" as the rule and the table of events. `backend/CLAUDE.md:41` now says it IS a scope rule, decided only by `personal_workspace_exists`.
- [ ] **Step 2:** `docs/api.md` and `llms.txt`: the two routes, the `409`, the agents' exception. The position integration edits the site itself, so for a site in a tenant it needs a tenant key.
- [ ] **Step 3:** `cd backend && uv run pytest tests/test_openapi.py` passes. Commit `docs: the personal workspace is optional (#735)`.
