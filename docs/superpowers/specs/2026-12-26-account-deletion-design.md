# Deleting your own account — design (#681)

## Why

The API can delete an account (`DELETE /api/users/me`), but no page of the app
offers it. It asks for the password only, says nothing about what goes with the
account, can't be undone, and refuses the only admin of a shared workspace
(#452), who has to delete each of those workspaces first.

## Goals

- Anyone can delete their account from Settings.
- Before confirming they see what goes, what stays and who else loses access.
- Up to three separate confirmations: password, two-factor code, email code.
- A shared workspace never stays without an admin: it is deleted with the
  account of its last one, who has confirmed it by name.
- An installation can set a wait before the data really goes, and the user can
  cancel until then.

## Non-goals

- Deleting a workspace on its own: unchanged, at once.
- Deleting somebody else's account: IPMaze has no instance administrator.
- Choosing a new admin for the user. The dialog says how to keep a workspace:
  make another member an admin first.
- A receipt by email. The email is a confirmation, not a notice.
- Deleting the account at the identity provider.

## Approaches

**A — delete in the request.** Simple and what the API does today. A mistake,
or a session in the wrong hands, costs everything. Kept as the default.

**B — ask an operator.** Nothing to build, but a self-hosted installation may
have nobody to ask, and IPMaze has no role for it. Rejected.

**C — schedule it, delete later.** The data stays for some days and the user can
cancel. It needs a suspended account, read-only workspaces and a periodic job.

**Chosen: A and C together**, one flow with a setting. The wait is 0 by default.

## What happens to each thing

| | Wait = 0 (default) | During a wait | At the end of it |
|---|---|---|---|
| The account | deleted | suspended | deleted |
| Personal | deleted | not reachable | deleted |
| Shared, another admin remains | stays | stays | stays |
| Shared, no other admin | deleted | read-only | deleted |

What the user added to a workspace that stays, stays (#443).

An admin whose own deletion is scheduled doesn't count as "another admin": not
in this list, and not when somebody leaves or changes role (`count_admins`).
With two admins who both go, the workspace goes with the later one.

## The setting

`ACCOUNT_DELETION_GRACE_DAYS`, a whole number of days, default `0`. Anything
else than 0 to 365 stops the start with a message. The dates are written on the
account when it is confirmed: changing the setting later moves nobody's.

## The confirmations

One screen each, in this order. The counter shows only the ones that apply.

| Account | Steps |
|---|---|
| Local | password → second factor, if there is one → email code, if usable |
| Identity provider | username typed out → email code, if usable |

- **Second factor**: the authenticator's code or a recovery code. An account
  with passkeys and no authenticator uses a passkey here, or a recovery code:
  otherwise the password alone would be enough for it. A passkey never replaces
  the password or the email code.
- **Email code**: six digits, valid 15 minutes. Usable when email is configured
  and the address is confirmed. An identity provider's account has no confirmed
  address in IPMaze: the one on the account is used.
- The email is sent only after the previous steps are right. When it can't be
  sent the step is not skipped: "Send again".
- Wrong passwords and codes have the limits the other proofs have. Five wrong
  email codes and that code is dead.

With an identity provider and `OIDC_PROFILE_EDITING_ENABLED=true` (the default)
the user can edit the address, so the email code proves less. The documentation
says so.

### On the server

A two-factor code works once, so the steps can't all be sent again at the end:
what was passed is kept in `account_deletion_proof`, one row per user (CASCADE):
the session it belongs to (`jti`), the steps passed, the email code's keyed hash
and the address it went to, the wrong tries, the expiry (15 minutes). Another
session, another address or an expired row starts from the beginning.

## API

All of it is for a browser session, never a token (#305).

| | |
|---|---|
| `GET /api/users/me/deletion` | What would happen: the workspaces, each `deleted` or `kept`, its other members and its date; the steps; the wait; what is scheduled already, if anything |
| `POST /api/users/me/deletion/proof` | One step, in order. Answers the next one, and sends the email when that is next |
| `DELETE /api/users/me` | The deletion. Body: `workspace_ids`, the ones the user saw as deleted; `active_until`, optional |
| `DELETE /api/users/me/deletion` | Cancel. No proof: signing in was one |

- `DELETE /api/users/me` answers 200 when the account is gone, **202** with the
  dates when it is scheduled.
- 403 `account_deletion_proof_required` while a step is missing. A password in
  the body is no longer enough. The app never called this route; the pull
  request says it for whoever has a script.
- 409 `account_deletion_changed` when `workspace_ids` isn't what would be deleted
  now (an admin left meanwhile). Nothing happens and the app shows the new list.
- `account_delete_last_admin` goes away.

### `active_until`

An optional date, at most 400 days ahead: the account keeps working normally
until then, and the wait starts there. It is for an account that is needed until
a known day, such as a handover. `GET …/deletion?active_until=` answers with the
dates it would give. When that parameter is there, the dialog offers "Use it
until <date>" or "Suspend it now"; otherwise it asks nothing.

## Data

- `User.suspended_from` and `User.delete_after`, both set or both NULL.
  Suspended is a comparison with the clock, never a flag a job has to turn on.
- Nothing on the workspace: "will be deleted", from when it is read-only and on
  which day are derived from its admins' dates. Cancelling, or a new admin,
  brings it back with nothing to undo.
- None of it is in an export, so the demo workspace doesn't change.

## While it is scheduled

**Until `suspended_from`** (only with `active_until`): everything works. A banner
on every page says the dates, with *Cancel the deletion*. No new workspace can be
created: it would go too, without having been in the list the user confirmed.

**Suspended:**

- `verify_jwt` and `resolve_api_token` refuse the account with 403
  `account_suspended`. Not 401, which the app reads as signed out. Only reading
  `/api/users/me`, the two deletion routes and signing out still answer.
- Signing in works and shows one page: the date, what goes, *Cancel the
  deletion*, *Sign out*.
- API tokens work again after a cancel: they are refused, not revoked.
- Username and email stay taken.

**A workspace that will be deleted:**

- Its members see a banner from the moment it is scheduled, and get one email if
  email is configured. `TenantRead` carries the two dates.
- When its last admin is suspended it is read-only for everyone, service tokens
  included: any unsafe method is 403 `workspace_closing`, checked once in
  `get_context`. Leaving it stays possible.
- Any member can export it, in a browser session, from the moment it is
  scheduled. Today an export is for admins, and its only admin can't sign in.
  A viewer can already read everything an export holds.

With no wait the members lose the workspace at once, and without email nobody
tells them. The dialog says it to whoever is deleting, with their number.

## The job

IPMaze has no periodic job yet. A task started in the lifespan runs at the start
and then every hour: it takes the accounts whose `delete_after` has passed, one
transaction each. An error is logged and that account is tried again next time.

Both ways of deleting use one function, `delete_account`, in
`backend/account_deletion.py`:

1. lock the user's workspaces in id order, then the user (`db_lock`), and read
   again: a cancel that came first wins, and two processes can't both do it;
2. delete the workspaces where no other admin is left, the scheduled ones
   counted this time: that workspace goes with the last of them;
3. detach what the user added to the others (`OWNED_MODELS`), delete the user.

A restored backup brings its dates along: an account whose day has passed is
deleted at the next start. The documentation says so.

Audited: scheduled, cancelled, deleted, and each workspace deleted.

## The app

**Settings → Profile**, last section, *Delete account*, for local and identity
provider accounts alike.

1. *What will be deleted* and *What stays*, workspace by workspace, with the
   other members' number, the date and *Export*; a checkbox to go on.
2. The confirmations, "1 of 3" and so on. The last button is *Delete account*.
3. No wait: signed out, and the copy kept for offline use is cleared. With a
   wait: the page a suspended account sees.

The first screen also says, when it is true:

- registration is closed: the account can't be created again from the app;
- the identity provider keeps its account: signing in again makes a new, empty
  one here;
- it can't be undone (no wait).

Texts in the six languages.

## Documentation

`docs/authentication.md`, `docs/configuration.md` and both `.env.example`,
`docs/api.md` (who can export), `backend/llms.txt`, `backend/CLAUDE.md`, and the
last-admin rule wherever it is stated.

## Tests

- What goes and what stays: one admin, two, two both scheduled, a cancel between.
- The steps: order, one missing, another session, expired, a code used twice,
  five wrong ones, no email, unconfirmed address, passkey only, identity provider.
- The list changed between the preview and the confirmation; two admins deleting
  their accounts at the same moment (SQLite and PostgreSQL).
- Suspended: every route but the allowed ones refuses, tokens too; cancel.
- A closing workspace: writes refused by role and by service token, export
  allowed to a viewer, back to normal after a cancel.
- The job: before and after the date, run twice, one account failing.
- The tests of #452 change: they assert the refusal this replaces.

## Order of work

Two pull requests, each complete by itself:

1. The flow with no wait: preview, confirmations, workspaces, the app.
2. The setting, the suspended account, the read-only workspace, the job, cancel
   and `active_until`. This one closes the issue.

## Left to the builder

Names of components and error texts, the banner's look, how `verify_jwt` marks
the routes that still answer, the mail budgets (`_MAIL_LIMITS`).
