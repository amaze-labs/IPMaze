# Deleting your own account, with a wait — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An installation can set a number of days between the confirmation and the deletion: meanwhile the account is suspended, the workspaces that go with it are read-only, and the user can cancel.

**Architecture:** Two dates on `User` are all that is stored. `backend/account_schedule.py` (new) reads them: the setting, who is suspended, which workspaces are closing. `dependencies.py` refuses on what it answers, `account_deletion.py` writes the dates and deletes, a task in the lifespan calls it every hour. The app gets a page for a suspended account and two banners.

**Tech Stack:** FastAPI, SQLModel, Alembic, pytest; React 19, TanStack Query, HeroUI 3, react-i18next.

**Spec:** `docs/superpowers/specs/2026-12-26-account-deletion-design.md` (#681). This plan is its second pull request; the first is on `main` (#684).

## Global Constraints

- `ACCOUNT_DELETION_GRACE_DAYS`: whole number, 0 to 365, default `0`; empty is `0`; anything else stops the start with a message. With `0` and no `active_until` nothing changes from today.
- The dates are written when the deletion is confirmed; changing the setting later moves nobody's.
- `verify_jwt` still returns exactly `{"user_id", "username"}`. A refusal to a signed-in user is a 403, never a 401.
- Nothing is stored on the workspace. Nothing goes in an export.
- Locks: Tenants in id order, then the User; `key_share=True` in `routers/`; what is decided on is read again after the lock.
- `active_until` is described everywhere as "an account that is needed until a known day, such as a handover", and nothing more.
- Texts in en, it, de, fr, es, pt; error codes in all six `errors.json`.
- Invented data only. No attribution lines in commits. `AGENTS.md` is not ours: never add it.
- Commits: Conventional Commits, `Refs #681`. No push, no pull request.

## Decided here, where the spec leaves it open

- `active_until` is a moment with its time zone (`AwareDatetime`): a bare date would end on a different day for each reader. Not in the future, or more than 400 days ahead: 422 `active_until_invalid`.
- A suspended account's `ipmz_` tokens are refused everywhere, `/api/users/me` included.
- Confirming again while a deletion is scheduled is a 409 `account_deletion_scheduled`: cancel first. The proof route answers the same, so no code is emailed for nothing.
- Scheduling deletes the `account_deletion_proof` row: after a cancel, deleting takes every confirmation again.
- Cancelling when nothing is scheduled is a 200 that changes nothing.
- `suspended` and `read_only` are said by the server, not computed by the app: its clock may be wrong.
- Members get the email at a confirmed address, or an identity provider's one: the rule of the email confirmation.

## Review Focus

1. A suspended user signs out: `logout` calls `verify_jwt` as a function and swallows its `ApiError`, so the cookie would go but the session would stay valid (Task 3).
2. An active admin removes a co-admin whose deletion is scheduled: counting "admins not scheduled ≤ 1" would refuse it. What counts is whether another one remains (Task 1).
3. The suspension begins while the app is open: the next request must lead to the page of a suspended account, not to a row of error toasts (Task 6).
4. A cancel sent while the job is at that account: either it is cancelled and nothing is lost, or it is gone and the answer is a 401 (Task 5).
5. A user who will be deleted opens a workspace after confirming, by any of the ways there are (Task 2).

---

### Task 1: The setting, the dates, and who still counts as an admin

**Files:**
- Create: `backend/account_schedule.py`, one Alembic revision
- Modify: `backend/models.py` (`User`), `backend/routers/tenants.py` (`count_admins` and its two callers), `backend/account_deletion.py` (`WorkspaceFate`, `workspaces_of`), `docs/configuration.md`, `.env.example`, `backend/.env.example`
- Test: `backend/tests/test_account_schedule.py`, the last-admin tests

**Interfaces — produces:**
- `User.suspended_from`, `User.delete_after`: `Optional[datetime]` (`UtcDateTime`), CHECK that both are set or both NULL. Never in `UserBase`.
- In `account_schedule.py`, importing `models` lazily as `dependencies.py` does:
  - `parse_grace_days(value: str | None) -> int` (raises `RuntimeError`), `GRACE_DAYS: int`, read at import
  - `is_suspended(user: User) -> bool`: `suspended_from <= now`
  - `@dataclass(frozen=True) Closing(read_only_from: datetime, delete_after: datetime)` with the property `read_only: bool`
  - `closing_workspaces(session, tenant_ids: Collection[UUID]) -> dict[UUID, Closing]`: only those with at least one admin and every admin scheduled; each date is the LATEST of its admins'. One query, however many workspaces.
  - `other_admins(session, tenant_id: UUID, user_id: UUID) -> int`: admins other than this one with no deletion scheduled. Takes the Tenant lock first, as `count_admins` did; it replaces it.
- `WorkspaceFate.others_until: datetime | None`: when every other admin is scheduled too, the latest of their `delete_after`. `deleted` becomes "no other admin without a scheduled deletion".

- [ ] **Step 1: Write the failing tests**

```python
@pytest.mark.parametrize("value, days", [(None, 0), ("", 0), ("0", 0), ("30", 30), ("365", 365)])
def test_the_wait_is_a_number_of_days(value, days): ...
@pytest.mark.parametrize("value", ["366", "-1", "1.5", "30d", "٣"])
def test_any_other_wait_stops_the_start(value): ...          # RuntimeError naming ACCOUNT_DELETION_GRACE_DAYS

def test_a_workspace_closes_when_every_admin_goes(...): ...   # one of two scheduled → {}; both → the later dates
def test_a_cancel_or_a_new_admin_reopens_it(...): ...         # → {}
def test_a_scheduled_admin_cannot_be_the_one_left(...): ...   # the other admin leaves, or is demoted → 409 last_admin
def test_a_scheduled_admin_can_be_removed_by_the_other(...): ...  # 200 (Review Focus 2)
def test_the_two_dates_go_together(...): ...                  # one alone → IntegrityError
```

- [ ] **Step 2: Run** `cd backend && uv run pytest tests/test_account_schedule.py -q`. Expected: FAIL, no module.
- [ ] **Step 3: Implement**, with the migration in batch mode; no index (one query an hour).
- [ ] **Step 4: Document the setting** in `docs/configuration.md` and both `.env.example`; nothing in `docker-compose.yml`.
- [ ] **Step 5: Run** `uv run pytest tests/test_account_schedule.py tests/test_account_deletion.py -q && uv run pytest -k "admin or tenant or migration" -q && uv run alembic check`. Expected: PASS, no drift.
- [ ] **Step 6: Commit** `feat: a wait before an account is deleted, set by the installation`

---

### Task 2: Scheduling, its dates, and cancelling

**Files:**
- Modify: `backend/account_deletion.py`, `backend/routers/account_deletion.py`, `backend/models.py`, `backend/routers/tenants.py` (`create_tenant`), `backend/routers/workspace.py` (`convert_personal_to_tenant`), the error catalog
- Test: `backend/tests/test_account_deletion_wait.py`

**Interfaces:**
- Consumes: Task 1.
- Produces, in `models.py`:
  - `DeletionDates(suspended_from: datetime, delete_after: datetime)`
  - `AccountDeletionPreview` gains `grace_days: int`, `scheduled: DeletionDates | None`, `if_now: DeletionDates | None` (null: it is gone at once), `if_until: DeletionDates | None` (only when `active_until` was asked)
  - `AccountDeletionWorkspace` gains `others_until: datetime | None`
  - `AccountDeletionRequest` gains `active_until: Optional[AwareDatetime] = None`
- Produces, in `account_deletion.py`:
  - `deletion_dates(active_until: datetime | None) -> DeletionDates | None`: `suspended_from` is `active_until` or now, `delete_after` is `GRACE_DAYS` later; None with a wait of 0 and no `active_until`
  - `schedule(session, user, dates: DeletionDates) -> None`, `cancel(session, user) -> bool`
  - `refuse_if_scheduled(session, user_id: UUID) -> None`: holds the user's row, reads it again, 409 `account_deletion_scheduled`

- [ ] **Step 1: Write the failing tests** (the wait set with `monkeypatch`)

```python
def test_with_a_wait_the_account_is_scheduled(...):
    ...
    assert r.status_code == 202
    assert r.json() == {"suspended_from": ..., "delete_after": ...}   # 30 days apart
    # the user, the workspaces and the session are all still there; the cookie is not cleared

def test_active_until_starts_the_wait_later(...): ...        # until + 30 days; with a wait of 0: 202, both dates = until
@pytest.mark.parametrize("until", ["yesterday", "in 401 days", "no time zone"])
def test_a_wrong_active_until_is_refused(until, ...): ...     # 422, on GET and on DELETE, nothing written
def test_the_preview_gives_the_dates(...): ...                # if_now, if_until, others_until, scheduled
def test_a_cancel_puts_everything_back(...): ...              # both NULL, workspaces open, 200 twice
def test_deleting_again_after_a_cancel_takes_the_steps_again(...): ...  # 403 account_deletion_proof_required
def test_what_is_scheduled_is_not_confirmed_twice(...): ...   # DELETE and proof → 409, no email sent
def test_no_new_workspace_while_scheduled(...): ...           # POST /api/tenants and convert-to-tenant → 409 (Review Focus 5)
def test_with_no_wait_a_workspace_goes_with_its_later_admin(...): ...
    # bob scheduled, alice deletes at once: the workspace stays, and goes with bob
def test_scheduling_and_cancelling_are_audited(...): ...      # user.delete_scheduled with dates and workspaces, user.delete_cancelled
```

- [ ] **Step 2: Run** `uv run pytest tests/test_account_deletion_wait.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.** `delete_me` keeps its checks and forks at the end: dates → schedule, 202, declared in `responses`; none → as today. `delete_user` deletes a workspace only when `deleted` and `others_until is None`. Cancelling is a browser session's, holds the user's row and reads it again. `create_tenant` and `convert_personal_to_tenant` call `refuse_if_scheduled` before they write.
- [ ] **Step 4: Run** the same command and `tests/test_account_deletion.py`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: schedule the deletion of an account, and cancel it`

---

### Task 3: The suspended account

**Files:**
- Modify: `backend/dependencies.py`, `backend/routers/users.py` (`read_me`, `logout`, `_to_user_read`), `backend/routers/account_deletion.py`, `backend/models.py` (`UserRead`), the error catalog
- Test: `backend/tests/test_account_suspended.py`

**Interfaces — produces:**
- `verify_jwt_suspended_too(...)` in `dependencies.py`: today's `verify_jwt`, same parameters and same answer. `verify_jwt` is that plus 403 `account_suspended`. Only four routes use the first: `GET /api/users/me`, `GET` and `DELETE /api/users/me/deletion`, `POST /api/logout`.
- `resolve_api_token` refuses a suspended account always, before `touch_last_used`.
- `UserRead` gains `suspended_from`, `delete_after` (both optional) and `suspended: bool = False`.

- [ ] **Step 1: Write the failing tests**

```python
def test_only_four_routes_answer_a_suspended_account(app, ...): ...
    # walks app.routes: every route that depends on verify_jwt or get_context answers 403 account_suspended,
    # so a route added later is covered without anybody remembering it
def test_signing_in_still_works(...): ...                     # password, TOTP, passkey: 200, then /me says suspended
def test_its_tokens_are_refused_and_come_back(...): ...       # ipmz_ 403 on /me too; 200 after the cancel
def test_signing_out_ends_the_session(...): ...               # a copy of the cookie → 401 (Review Focus 1)
def test_nothing_changes_before_the_day(...): ...             # active_until ahead: writes, tokens, all 200
def test_username_and_email_stay_taken(...): ...
```

- [ ] **Step 2: Run** `uv run pytest tests/test_account_suspended.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.** `get_context` calls `verify_jwt` as a function: check it takes the strict one.
- [ ] **Step 4: Run** the same command, then `-k "auth or token or mfa or passkey or oidc or logout"`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: an account waiting to be deleted is suspended`

---

### Task 4: The workspace that is closing

**Files:**
- Modify: `backend/dependencies.py` (`get_context`), `backend/models.py` (`TenantRead`), `backend/routers/tenants.py`, `backend/routers/workspace.py`, `backend/routers/transfer.py` (`export_all`), `backend/rate_limit.py` (`_MAIL_LIMITS`), `backend/routers/account_deletion.py`, the error catalog, `docs/api.md`, `backend/llms.txt`
- Test: `backend/tests/test_workspace_closing.py`

**Interfaces:**
- Consumes: `closing_workspaces`.
- Produces: `TenantRead` (and so `TenantWithRoleRead`) gains `read_only_from`, `delete_after` (both optional) and `read_only: bool = False`, filled by one helper on every route that answers with it.

- [ ] **Step 1: Write the failing tests**

```python
@pytest.mark.parametrize("who", ["manager", "manager's ipmz_ token", "ipmzt_ manager"])
def test_a_closing_workspace_is_read_only(who, ...): ...      # GET 200; POST, PUT, DELETE, import → 403 workspace_closing
def test_it_is_not_before_its_last_admin_is_suspended(...): ...   # scheduled only, or one admin of two: 200
def test_leaving_it_stays_possible(...): ...                  # 200
def test_any_member_can_export_it(...): ...                   # viewer, browser: 200 from the scheduling on; before it 403;
                                                              # an ipmz_ or ipmzt_ token: 403 transfer_admin_only always
def test_a_cancel_opens_it_again(...): ...                    # writes 200, a viewer's export 403
def test_the_list_carries_the_dates(...): ...                 # GET /api/tenants and /api/tenants/{id}
def test_the_members_get_one_email(...): ...
    # confirmed address yes, unconfirmed no, the one deleting no, no mail configured → 202 all the same
```

- [ ] **Step 2: Run** `uv run pytest tests/test_workspace_closing.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.** The check is at the end of `get_context`, for both kinds of caller, only on an unsafe method in a workspace: a read costs no query more. The other workspace routes need nothing: with every admin suspended, only leaving is left to a member.
- [ ] **Step 4: The email**, sent after the commit in a `BackgroundTasks`, written like the invitation's (`invitations.email_text`): the workspace, the day it becomes read-only, the day it goes, how to export it. It names nobody. Budget `closing`: 3 an hour for a recipient, 100 for the installation; over it the email is skipped and logged, the deletion goes on.
- [ ] **Step 5: Document** who can export in `docs/api.md`, and the two 403 codes in `backend/llms.txt`.
- [ ] **Step 6: Run** the same command, then `-k "tenant or export or transfer or openapi or llms"`. Expected: PASS.
- [ ] **Step 7: Commit** `feat: a workspace about to be deleted is read-only, and its members can export it`

---

### Task 5: The job

**Files:**
- Modify: `backend/account_deletion.py`, `backend/main.py` (`lifespan`), `docs/authentication.md`, `backend/CLAUDE.md`
- Test: `backend/tests/test_account_deletion_job.py`

**Interfaces — produces:**
- `delete_account(session, user_id: UUID) -> bool`: holds the workspaces and the user, reads again, and only when `delete_after` has passed audits (`user.delete`, with the workspaces) and deletes. False when the user is gone, has cancelled, or its workspaces changed while it waited for them: next hour. The caller commits.
- `delete_due_accounts() -> int`: one session and one transaction for each account; an error is logged with the user's id and the next one is tried.
- The lock, the audit event and `delete_user` are the ones `DELETE /api/users/me` uses: `hold_account` splits into the part with no request and the part that checks the session.

- [ ] **Step 1: Write the failing tests**

```python
def test_an_account_goes_when_its_day_has_passed(...): ...    # and not one second before; Personal and workspaces with it
def test_running_twice_changes_nothing(...): ...              # 1, then 0
def test_one_failing_does_not_stop_the_others(...): ...       # logged; it goes on the next run
def test_a_cancel_that_came_first_wins(...): ...              # cancelled after the list was read → False (Review Focus 4)
def test_two_admins_and_the_workspace_goes_with_the_later(...): ...
def test_a_workspace_with_a_new_admin_stays(...): ...         # and keeps what the user had added
def test_the_job_runs_at_the_start_and_stops_with_the_app(...): ...
```

- [ ] **Step 2: Run** `uv run pytest tests/test_account_deletion_job.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.** An `asyncio` task created before the `yield`, the work in `asyncio.to_thread`, then an hour's wait on an `asyncio.Event`; at shutdown set the event and await the task before `engine.dispose()`. The start never waits for it, and nothing it raises ends the loop. It runs with a wait of 0 too: somebody may be scheduled from before.
- [ ] **Step 4: Document** in `docs/authentication.md` (the wait, the suspended account, cancelling, the read-only workspace, a restored backup brings its dates along) and `backend/CLAUDE.md` (the rules above, the last-admin one included).
- [ ] **Step 5: Run** the same command. Expected: PASS.
- [ ] **Step 6: Commit** `feat: delete the accounts whose wait is over`

---

### Task 6: The app

**Files:**
- Create: `frontend/src/pages/SuspendedAccountPage.tsx`, `frontend/src/components/layout/DeletionBanner.tsx`
- Modify: `frontend/src/api/{schemas,client}.ts`, `frontend/src/api/endpoints/accountDeletion.ts`, `frontend/src/auth/{AuthContext,TenantContext,ProtectedRoute}.tsx`, `frontend/src/components/layout/AppShell.tsx`, `frontend/src/components/settings/DeleteAccountDialog.tsx`, the workspace settings page (export for every member), the six locales

**Interfaces:**
- Consumes: the fields of Tasks 2, 3 and 4.
- Produces: `deleteAccount(workspaceIds, activeUntil?) → DeletionDates | null` (null: gone), `cancelAccountDeletion()`.

- [ ] **Step 1: Schemas, endpoints, events.** A 403 `account_suspended` reads the account again; a 403 `workspace_closing` reads the workspaces again, both once, as `ipmaze:workspace-mfa-required` does. Run `npm run typecheck`. Expected: no errors.
- [ ] **Step 2: The page of a suspended account.** Shown in place of the whole app, and of `TenantContext`'s first load, which would wait for ever. The day, what goes (from the preview), *Cancel the deletion*, *Sign out*. The copy kept for offline use is deleted when the account is found suspended.
- [ ] **Step 3: The banners**, next to `OfflineBanner`, look and all. The account's: "Your account will be suspended on <date> and deleted on <date>", with *Cancel the deletion*. The workspace's: "This workspace will be deleted on <date>", "read-only from <date>" or "read-only" as it is, with *Export*. Both can show.
- [ ] **Step 4: Read-only.** `canWrite` is false in a workspace that is `read_only`.
- [ ] **Step 5: The dialog.** With a wait: the day on each row that goes (the later of `if_….delete_after` and `others_until`), "You can cancel until <date>" in place of `noUndo`, "They can read and export it until <date>" in place of `atOnce`. With `if_until`: a choice before the checkbox, "Use it until <date>" (chosen) or "Suspend it now"; without it nothing is asked. A 202 closes the dialog and reads the account again; a 200 is as today.
- [ ] **Step 6: Texts** in the six languages, by the glossary of `src/i18n/README.md`.
- [ ] **Step 7: Run** `npm run typecheck && npm run build`. Expected: both pass.
- [ ] **Step 8: Walk through it in a browser**, light and dark, 390 px and 1440 px: wait 30 and wait 0; `if_until` from a stubbed answer, both choices; the suspended page after the confirmation, after signing in, and when the day comes with the app open (Review Focus 3); a cancel from the page and from the banner; the workspace seen by a viewer and a manager, before and after it is read-only; the export by a viewer; a second tab.
- [ ] **Step 9: Commit** `feat: see, use and cancel the wait before an account is deleted`

---

### Before the pull request

- [ ] `cd backend && uv sync --locked && uv run pytest -n auto -q && uv run alembic check`, output to a file.
- [ ] The `API contract` job's command from `verify-backend.yml`, on SQLite and on a throwaway PostgreSQL.
- [ ] Against that PostgreSQL, by a script outside the repository: a cancel and the job at the same moment; two jobs at once; two admins scheduling at once. No deadlock, never a workspace without an admin nor one deleted that somebody still administers.
- [ ] `cd frontend && npm ci && npm run typecheck && npm run build`
- [ ] `git diff origin/main --stat`: no `AGENTS.md`, nothing personal.
- [ ] The description says `Closes #681`.
