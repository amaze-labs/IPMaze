# Workspace invitations — design (#304)

## Why

Today a workspace admin adds **any** existing account to their workspace with
`POST /api/tenants/{id}/members`: no consent, and the answer (201 / 404) says
whether a username or email is registered. The response, and `list_members`
from then on, carries the member's email, name and avatar. Every user can
create a workspace and become its admin, so on a multi-customer instance one
customer can enumerate accounts and read other customers' identities, and a
stranger's workspace appears in someone's switcher uninvited
(`backend/routers/tenants.py:277` `add_member`, `TenantMemberRead` in
`backend/models.py`).

The fix the owner chose: **invitations** the invited person accepts or
declines, delivered **both in the app and by email** (email only when SMTP is
configured), and an emailed invitation to an address with no account is an
invitation to **create an account and join** in one step.

## Goals

- Nobody joins a workspace without accepting.
- Creating an invitation answers the same whatever the identifier is
  (existing account, unknown username, unknown email, account without email):
  no account-existence oracle.
- An admin sees only what they typed until the person accepts; name, email
  and avatar show up only for accepted members.
- Works without SMTP (in-app only) and with it (in-app + email).
- An email invitation to an address with no account lets that person sign up
  and join, even when `REGISTRATION_ENABLED=false`.
- Works in both `AUTH_MODE`s.

## Non-goals

- Changing existing memberships: people already in a workspace stay.
- Hiding accepted members' email from other members (`list_members` keeps
  returning it, as today). Accepting an invitation is the consent.
- Email verification of accounts in general.
- Invitations for service-account tokens (`ipmzt_`), which are unchanged.

## Anti-goals (a failure even if it works)

- Any response, status code, timing or error text on the invite route that
  differs between "account exists" and "doesn't".
- A workspace showing up in someone's switcher before they accepted.
- Usable invitation links recoverable from the database (tokens are stored
  hashed, like password-reset tokens).
- An account that registers later with someone else's email seeing that
  person's invitations in the app.

## Decided by the owner

1. Invitations, not direct adds.
2. Both channels: in-app always, email when SMTP is configured.
3. An email to an address without an account invites them to create one and
   join the workspace.
4. Accepted members' email stays visible to the workspace, as today.
5. (Proposed, accepted with "go on") The invite link can create an account
   even when `REGISTRATION_ENABLED=false`.
6. `POST /api/tenants/{id}/members` is deleted, shipped as a breaking change
   (`feat!:`, major version).
7. With SSO (`AUTH_MODE=oidc`) only people who already have an account can be
   invited: an email with no account gets nothing.

## The design

### Data: `tenant_invitation` (new table, Alembic migration)

| column | |
|---|---|
| `id` | UUID PK |
| `tenant_id` | FK `tenant.id`, `ON DELETE CASCADE`, indexed |
| `role` | `admin` / `manager` / `viewer` (`ALLOWED_TENANT_ROLES`) |
| `identifier` | what the admin typed, trimmed (≤ `EMAIL_MAX`). The only identity the admin ever sees. |
| `email` | normalized email the link was sent to, or NULL (nothing emailed) |
| `invitee_user_id` | FK `user.id`, `ON DELETE CASCADE`, nullable, indexed — the account that sees it **in the app** |
| `token_hash` | SHA-256 of the emailed link's token, unique, nullable (NULL = no email sent) |
| `signup_allowed` | bool, default false — true only when an **email** was typed and **no account** had it at creation: the only case where the link may create an account |
| `invited_by_user_id` | FK `user.id`, `ON DELETE SET NULL`, nullable |
| `created_at`, `expires_at` | `UtcDateTime`; `expires_at = created_at + 7 days` |

Only **pending** invitations are rows. Accept, decline, cancel and expiry
delete the row; the history is in the audit log. An expired row is ignored
on every read and pruned when the tenant's invitations are listed or a new
one is created.

### Resolving what the admin typed (server-side, never reported back)

- **A username** that names an account → `invitee_user_id` = that account; if
  SMTP is on and the account has an email, a link is emailed to it too
  (`email` = that address).
- **An email address**:
  - exactly one account has it → `invitee_user_id` = that account, and the
    link is emailed (SMTP on);
  - several accounts share it → no `invitee_user_id` (IPMaze can't tell which
    one is meant), link emailed (SMTP on); whoever opens the link chooses
    which account joins by signing into it;
  - no account → local auth only: no `invitee_user_id`, `signup_allowed =
    true`; link emailed (SMTP on) as a sign-up invitation. With
    `AUTH_MODE=oidc` nothing is sent and the row is treated like an unknown
    username (no `email`, no `signup_allowed`); it just expires.
- **Anything else** (unknown username, malformed text) → a row with neither
  `invitee_user_id` nor `email`: it sits in the admin's pending list and
  expires. That is the price of not saying "no such user".

`invitee_user_id` is fixed at creation, so an account that later registers
with the same email does **not** see the invitation in the app (anti-goal 4).
The emailed link is the proof of owning the address.

The response is always `201` with the same `TenantInvitationRead` shape:
`{id, identifier, role, invited_by, created_at, expires_at}`. Emails go out
from `BackgroundTasks` (like password reset) so the SMTP round-trip doesn't
show in the response time, and the no-match path does the same hashing work.

Exceptions that don't leak anything new:
- The identifier resolves to someone who is **already a member** → `409`
  (the admin already sees them in the member list).
- A pending invitation with the **same identifier** exists → it is replaced
  (new token, new expiry, email re-sent): re-inviting = resending.

### API

Admin (path-scoped, `verify_jwt`, `_require_admin`, like the other tenant routes):

- `POST /api/tenants/{id}/invitations {identifier, role}` → `201` (added to
  the `tests/test_status_codes.py` create set). Rate-limited: 10/min per admin
  (`invitation_create_limiter`), against using IPMaze to spam email.
- `GET /api/tenants/{id}/invitations` → pending ones.
- `DELETE /api/tenants/{id}/invitations/{inv_id}` → cancel.
- `POST /api/tenants/{id}/members` is **deleted** (owner's decision), with
  `MemberAddRequest`, its SPA client and its entry in the
  `tests/test_status_codes.py` create set. The commit that removes it is
  `feat!:` — a major release.

Invited person, signed in (`verify_jwt`, browser session or `ipmz_`
read-write token; a `read` token is already refused on writes):

- `GET /api/invitations` → invitations whose `invitee_user_id` is me:
  `{id, tenant_name, invited_by, role, expires_at}`.
- `POST /api/invitations/{id}/accept` → creates the `TenantMembership` with
  the invitation's role, deletes the row.
- `POST /api/invitations/{id}/decline` → deletes the row.

Link holder (token in the JSON body, never in the URL path — same as
password reset; per-IP limit 10/min, `invitation_token_limiter`):

- `POST /api/invitations/link/lookup {token}` (public) →
  `{tenant_name, invited_by, role, email, expires_at, can_register}` or
  `400` "This invitation is invalid or has expired." `can_register` =
  `signup_allowed` AND local mode AND no account has that email now.
- `POST /api/invitations/link/accept {token}` (signed in) → joins the
  signed-in account. When the invitation is bound to an account
  (`invitee_user_id` set), only THAT account may accept (`403` "This
  invitation is for another account"); an unbound one (email shared by
  several accounts, or sent to an address with no account) joins whoever is
  signed in — holding the link is the proof. Already a member → the row is
  deleted and the answer says so (200).
- `POST /api/invitations/link/decline {token}` (public) → deletes the row.
- `POST /api/invitations/link/register {token, username, password, full_name?}`
  (public, `AUTH_MODE=local` only, works with `REGISTRATION_ENABLED=false`,
  refused with `400` unless `can_register` holds — so it never creates a
  second account for an address that already has one)
  → creates the account with `email` = the invitation's `email` (the field is
  not editable), password policy as in `register`, the membership, deletes
  the invitation and **signs the new account in** (session cookie set, like
  login). Username taken → `400` as in `register`. Rate-limited with
  `register_limiter`.

Every accept / decline / cancel / create is audited in the tenant's audit
log: `invitation.create` (target_label = the identifier typed),
`invitation.cancel`, `invitation.accept` (actor = the joining account),
`invitation.decline`.

### Emails (`mailer.send`, `PUBLIC_BASE_URL` / request origin like password reset)

Link: `{base}/invite?token=<token>`.

- To an address with an account: "{inviter} invited you to the workspace
  "{name}" on IPMaze as {role}. Open this link to accept or decline: … It
  expires in 7 days."
- To an address without one: same, but "Open this link to create your
  account and join: …". (Local auth only: with SSO nothing is sent to an
  address without an account.)

The person reading the email learns whether they have an account; the admin
doesn't.

### SPA

- **Workspace settings → Members** (`components/tenants/TenantSettingsModal.tsx`):
  the "Add member" form becomes **Invite** (identifier + role) and answers
  "Invitation sent". Below the members, **Pending invitations**: what was
  typed, role, sent date, expiry, Cancel; and Resend (re-invite).
- **Pending invitations for me** (`components/layout/TenantSwitcher.tsx`): a
  count badge on the switcher and, at the top of its menu, one row per
  invitation — workspace name, "invited by alice as manager", Accept /
  Decline. Accepting refreshes the tenant list and switches to the new
  workspace. *(Placement is my call — see the list at the end.)*
- **`/invite?token=…`** (new public page, like `/reset-password`): looks the
  token up, then
  - invalid / expired → message + link to the app;
  - signed in → "Join "{name}" as {role} — you'll join as **{username}**",
    Accept / Decline;
  - signed in as another account than a bound invitation's → "This
    invitation is for another account" + Sign out;
  - not signed in, local mode → **Create account** (username, password,
    optional full name; email shown, locked) only when `can_register`, and
    **I already have an account → Sign in**, which returns to this page
    after login;
  - not signed in, OIDC mode → **Sign in with SSO**; the token is kept in
    `sessionStorage` and the SPA comes back to `/invite?token=…` after the
    callback lands on `/` (no backend change to the OIDC flow).
- The login page learns to return to `/invite?token=…` after a successful
  sign-in (MFA included) instead of always `/`.

### Docs

`docs/authentication.md` (Shared workspaces: inviting, the link, sign-up
through it even with registration closed; in OIDC mode an invited address
still has to pass `OIDC_ALLOWED_EMAILS`, which stays as it is), `docs/api.md` (the new routes,
the removed one), `backend/CLAUDE.md` (the invitation rules next to
password recovery), `SECURITY.md` only if a new trade-off appears.

## Constraints

- Scoping rules unchanged: membership is still a `TenantMembership` row;
  nothing in `_scope.py` / `get_context` reads invitations.
- `verify_jwt`'s return shape is untouched.
- Migration via Alembic autogenerate, FKs named `fk_<table>_<col>_<reftable>`,
  `import db_types` for the `UtcDateTime` columns, `alembic check` clean.
- Nothing personal in tests, fixtures or screenshots (`alice`, `bravo`,
  `example.com`).
- One commit per concern: backend (model + migration + routes + tests),
  SPA, docs.

## Left to the builder

Component structure and copy details in the SPA; exact module split
(`routers/invitations.py` + a small `invitations.py` helper next to
`password_reset.py` is the expected shape); test layout.

## Calls I made (check these)

- Invitations expire after **7 days**.
- Re-inviting the same identifier **replaces** the pending one (resend).
- An unknown username still creates a pending row that just expires.
- An email shared by several accounts → link only, no in-app invitation.
- The emailed link joins only the bound account when the invitation names
  one; otherwise whoever is signed in when it's opened.
- The link creates an account only when the typed email had no account
  (`signup_allowed`) and still has none.
- Declining through the link needs no sign-in.
- Signing up through the link signs the new account straight in.
- In-app invitations live in the **workspace switcher** (badge + rows at the
  top of its menu).
