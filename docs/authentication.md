# Authentication and access

- [Local accounts](#local-accounts)
- [Two-factor authentication](#two-factor-authentication)
- [Passkeys](#passkeys)
- [Password recovery](#password-recovery)
- [Single sign-on (OIDC)](#single-sign-on-oidc)
- [Sessions](#sessions)
- [API tokens](#api-tokens)
- [Shared workspaces](#shared-workspaces)
- [Deleting your account](#deleting-your-account)
- [Encrypted Wi-Fi passwords](#encrypted-wi-fi-passwords)

## Local accounts

The default (`AUTH_MODE=local`): username and password, accounts created by
registering. Registration is open until you close it with
`REGISTRATION_ENABLED=false`, and it is the only way to create an account —
see [The first account](installation.md#the-first-account).

An account's email is optional, so by default an account can end up with no
way to [recover its password](#password-recovery). `EMAIL_REQUIRED=true`
makes it mandatory: sign-up refuses an account without an email, an email can
be changed but not removed, and a signed-in user whose account has none is
asked for it (with the current password) before the web app opens, the only
other choice being to sign out. The prompt is the web app's: API tokens of
such an account keep working. Recovery still needs the server to be able to
send email; without it an address is taken as it is typed.

Where the server sends email ([SMTP](configuration.md#email-smtp)), an address
has to be confirmed. The one typed at sign-up or in the profile waits, and
becomes the account's email when the link sent to it is opened and confirmed,
within 24 hours; until then the account keeps the email it had, or has none.
With `EMAIL_REQUIRED=true` a new account waits for that link before the web app
opens. *Settings* sends the link again or drops the waiting address. A password
change or reset drops it too.

Accounts that already had an email keep it, unconfirmed, and recovery still
works for them: *Settings* offers to confirm it. Until they do, the address
goes to whoever confirms it first from another account, and theirs is left
without one. A confirmed address is never taken away this way: its owner gets an
email saying that someone entered it.

An email belongs to one local account, whatever its case. Without SMTP,
sign-up and the profile refuse an address another account has; with it, only
the link can say so, and only to whoever reads that mailbox. Accounts that shared one before
this rule all keep signing in, but only the oldest holds the address: a
recovery by email goes to that one, the others recover by username and, with
`EMAIL_REQUIRED=true`, are asked for a different address. Single sign-on
accounts are not concerned, their provider owns the address.

A username is unique regardless of case: with `alice` registered, `Alice`
is taken. Spaces around it are dropped, at sign-in too, and it can't contain
`@` (the invitation and password-reset forms read a name with one as an
email) or control characters. Accounts created before these rules keep their names
and sign in as before; two of them whose names differ only in case both
stay.

People sign in with their username or their email; the case of the email doesn't
count. An address still waiting for its link is not the account's email yet, so until it
is confirmed only the username works. Of the accounts that share an address
from before the rule above, the email signs in to the one that holds it.

Passwords need at least 15 characters and nothing else: no required digits or
symbols, following NIST SP 800-63B. A passphrase is the intended use.
`PASSWORD_BREACH_CHECK_ENABLED=true` also refuses passwords known from
breaches. Each user edits their profile and avatar in *Settings →
Profile*, and their password in *Settings → Security*.

Login is limited to 5 attempts a minute per IP address and 5 per username. The
per-username limit stops a spray from many addresses at one account, but it
must not let anyone keep you out by typing wrong passwords for your username.
So once a username is over its limit, an address that has made no login
attempt for a minute still gets one try, and only the right password gets
in; a wrong one answers `429` like the limit. Those tries are capped at 10 a
minute per username. The trade-off: a spray from many addresses gets up to 15
guesses a minute at one account instead of 5, and keeping an account locked
out takes many addresses, not one. An email typed in place of the username has
the same limits, counted apart: sharing them would tell anyone which account an
email belongs to.

## Two-factor authentication

Any local user can add a second step from *Settings → Security → Two-factor
authentication*: confirm it's you, scan the QR code with an authenticator app
(anything that speaks TOTP — 1Password, Bitwarden, Google Authenticator, Authy,
…), confirm one code, and keep the ten [recovery codes](#recovery-codes) shown
once. From then on signing in with the password asks for a 6-digit code, or a
recovery code in its place. Signing in with a [passkey](#passkeys) asks for
neither.

- Codes are single-use, and the code step is rate-limited.
- Turning it on signs out every other session of the account. Turning it on or
  off asks you to [confirm it's you](#confirming-its-you).
- It is per user and opt-in, except in a workspace that
  [requires it](#requiring-two-factor-in-a-workspace).
- [API tokens](#api-tokens) don't ask for a code: they are meant for scripts.
- With single sign-on the provider handles two-factor; IPMaze's own is
  disabled.
- A user who lost both the authenticator and the recovery codes, and has no
  passkey to sign in with, needs
  [whoever runs the installation](#letting-a-user-back-in).
- The secret behind the codes can be
  [encrypted in the database](installation.md#encrypting-the-two-factor-secrets)
  with a key of your own. Users notice nothing.

#### Letting a user back in

For whoever runs the installation, when a user can't sign in any more, or can't
manage their passkeys in *Settings*. **Check who is asking first**, in a way
that doesn't go through the account: "I lost my phone" is also a common way to
steal one.

With the app running; write the username, capitals included, in place of
`alice`:

```bash
docker compose exec ipmaze python -m account_recovery disable-mfa alice
docker compose exec ipmaze python -m account_recovery remove-passkeys alice
```

Without Compose, run the same `python -m account_recovery …` in the app's
container: `docker exec -it ipmaze …`, or the console of your container manager.

- **`disable-mfa`**, when the user lost the authenticator app and the recovery
  codes: it turns two-factor off, as in *Settings*, and the password alone
  signs in. If the account has passkeys it leaves them there, with the recovery
  codes: a code the user still has is what lets them
  [add a new passkey](#losing-a-passkey).
- **`remove-passkeys`**, when somebody else added a passkey, or the only one is
  lost and there is no recovery code left: it removes all the passkeys of the
  account and its recovery codes. While two-factor is on it refuses: with the
  authenticator app the user can remove a passkey in *Settings*, and then
  regenerate the recovery codes. Without the app, run `disable-mfa` first.

If somebody else added a passkey, the user changes the password before you
remove it, in *Settings* or [by email](#password-recovery): whoever knows the
old one could add a passkey again.

Each command shows the account it found and asks before it changes anything;
`--yes` skips the question. Both sign the account out everywhere, and leave a
row in the database's `audit_event` table. The password and the data stay as
they are, and so do the [API tokens](#api-tokens): the user revokes the ones
they don't recognise.

The user then signs in with the password, turns two-factor on or adds a passkey,
and saves the ten recovery codes shown. A workspace that
[requires two-factor](#requiring-two-factor-in-a-workspace) stays closed to them
until then.

## Passkeys

A passkey signs you in with your fingerprint, your face, a device's screen lock
or a security key. It takes the place of the password **and** of the two-factor
code: there is nothing to type, not even the username, except the PIN if your
device or security key asks for one. It is one more way in, not a replacement
on the account: the password and the authenticator app stay as they are and
keep working.

Passkeys are for local accounts; with single sign-on, signing in is the
provider's business. They also need the address of the installation in
[`PUBLIC_BASE_URL`](configuration.md#network-and-proxy): https with a domain
name. Without it they are not offered, and *Settings* says why.

They are in *Settings → Security → Passkeys*:

- **Add passkey**: [confirm it's you](#confirming-its-you), name it after the
  place it is kept in ("Work laptop"), and the browser asks you to create it. An
  account can have 20. Your other sessions stay signed in.
- **Rename** changes only the name, at any time.
- **Remove** asks you to confirm it's you, and signs out every other session.
  Delete the passkey from the device or the password manager too: IPMaze can't
  do that. If you confirm with the password, the session you are in counts as
  opened with the password from then on, which matters in a workspace that
  [requires two-factor](#requiring-two-factor-in-a-workspace).

*Synced* marks a passkey that its password manager keeps a copy of, so it can
be on more than one device. One marked *Not usable at this address* or
*Algorithm turned off* [has stopped working](#when-passkeys-stop-working).

Where the server sends [email](configuration.md#email-smtp), the owner of an
account with an address is told when a passkey is added or removed, up to an
[hourly limit](installation.md#hardening-a-public-instance). Without SMTP
nobody is: look at the list now and then, it shows when each one was added and
last used. If there is one you didn't add, change your password and remove it.
If that asks for a code you don't have, whoever runs the installation can
[remove it for you](#letting-a-user-back-in).

#### Confirming it's you

Adding or removing a passkey, and turning two-factor on or off, take more than
an open session. Either will do:

- one of your passkeys;
- your password and, if two-factor is on or the account has a passkey, also a
  code: from the authenticator app, or a recovery code.

#### Recovery codes

The ten recovery codes belong to the account, not to the authenticator app.
They are shown once, with whichever comes first, two-factor or a passkey;
adding the other keeps the codes you have, or shows a new ten if you have used
them all. They go away when the last of the two does. Each works once.

*Regenerate recovery codes* replaces them. It asks for a passkey or a code from
the authenticator app: a recovery code can't make new ones.

#### Losing a passkey

- **You have another passkey, or the password and the authenticator app**: sign
  in with that, add a new passkey and remove the lost one.
- **You have the password and a recovery code, and two-factor is off**: sign in
  with the password and add a new passkey with the password and the code. Then
  remove the lost one with the new passkey, and regenerate the codes.
- **The same, but two-factor is on and the authenticator app is lost too**: it
  takes two codes, one to sign in and one to add the passkey. If you have only
  one left, don't sign in with it: there would be none to add the passkey with.
  Add it where you are still signed in. If that is nowhere, ask whoever runs the
  installation to
  [turn two-factor off](#letting-a-user-back-in): the password
  then signs you in, and the code adds the passkey.
- **You have the password and nothing else**: with two-factor off you can still
  sign in, and your data is there, except in a workspace that
  [requires two-factor](#requiring-two-factor-in-a-workspace). But you can no
  longer add or remove a passkey, turn two-factor on or get new recovery codes.
  With two-factor on you can't sign in either. Only whoever runs the
  installation [can undo it](#letting-a-user-back-in): save the codes when they
  are shown.

If you forgot the password too, a [password reset](#password-recovery) by email
gives you a new one, and nothing more: it keeps the passkeys and the two-factor.
Where the server sends no email there is no reset.

#### When passkeys stop working

A passkey works only at the host name it was made at. It stops signing in when
the installation [changes that name](configuration.md#network-and-proxy), which
stops every passkey at once, or when its operator
[turns its algorithm off](configuration.md#passkey-algorithms). It stays in the
list, and works again if the change is undone. You can still rename it. Removing
it asks you to confirm it's you, with a recovery code if you have nothing else.

For you it is then a [lost passkey](#losing-a-passkey). With two-factor off and
no other passkey, the password signs you in, but adding or removing a passkey,
or turning two-factor on, takes a recovery code. Without one you can't, unless
the change is undone or whoever runs the installation
[removes the passkey](#letting-a-user-back-in). A
workspace that requires two-factor stays closed until you add a new passkey or
turn two-factor on.

So if you run the installation, tell people before you make a change like that,
while their passkeys still work: with one they can turn two-factor on, or
regenerate the recovery codes if they no longer have them. Where the change
leaves passkeys not offered at all, nobody can add a new one: the old one is
removed with the password and a code.

## Password recovery

Set the `SMTP_*` variables and `PUBLIC_BASE_URL`
([Configuration](configuration.md#email-smtp)) and the login page gets a
"Forgot password?" link. A local user enters their username or email and
receives a link that works once, for 30 minutes. An address still waiting to be
confirmed receives none: an account that never confirmed one has no way to
recover its password. The page answers the same whether or not the account
exists, so it can't be used to find out who has one. A reset signs out every
session of the account; two-factor stays on, and the passkeys keep signing in:
the email says how many can, so that you can remove
[one you didn't add](#passkeys). The link always points at `PUBLIC_BASE_URL`,
never at the address the request came in on: otherwise anyone could ask for a
reset of your account with a forged `Host` and get a genuine email sending your
link to their server.

Because the link goes to the account's email, changing that email asks for
the current password. An account signed in through OIDC has no password here
and is not asked. [Deleting the account](#deleting-your-account) asks for more.

An email address, on an account or in an invitation, must be plain ASCII:
many mail servers refuse an internationalised one, and the link would never
arrive. Write an international domain in its `xn--` form
(`user@xn--bcher-kva.example`).

Without SMTP there is no self-service reset; an account can always change its
own password from *Settings*.

## Single sign-on (OIDC)

With `AUTH_MODE=oidc` the login page shows one button that sends the user to
your identity provider (Authorization Code flow with PKCE). Local login,
registration and password changes are turned off.

On a user's first login IPMaze creates their account, bound to the provider's
subject (`sub`), not to the username — they can rename themselves freely
later. If the username is already taken by another account (in any case),
the new one gets
a short random suffix (`alice-a3f9c1d2`) rather than taking the existing
account over. A local account is never handed to a provider identity
(`OIDC_LINK_LOCAL_BY_USERNAME` is retired): to keep a local account's data,
export it from that account (*Manage workspace → Backup*) and import it into the SSO
one.

Register IPMaze at the provider as a confidential client with the redirect
URI `https://<your host>/api/auth/oidc/callback`. For example, with Authentik:

```bash
AUTH_MODE=oidc
OIDC_ISSUER=https://authentik.example.com/application/o/ipmaze
OIDC_CLIENT_ID=ipmaze
OIDC_CLIENT_SECRET=<from Authentik>
OIDC_REDIRECT_URI=https://ipmaze.example.com/api/auth/oidc/callback
OIDC_BUTTON_LABEL="Sign in with Authentik"
```

Keycloak (`OIDC_ISSUER=https://keycloak.example.com/realms/<realm>`), Google
(`https://accounts.google.com`) and others work the same way — only the issuer
and the credentials change. With a public provider such as Google, set
`OIDC_ALLOWED_EMAILS`, or anybody with an account there can sign in.

Profile fields stay editable in IPMaze unless
`OIDC_PROFILE_EDITING_ENABLED=false`, which refreshes them from the provider
at every login instead. Without an uploaded avatar, the Gravatar of the
user's email is shown (`GRAVATAR_ENABLED=false`: their initials, and nothing
is sent to gravatar.com).

## Sessions

The web app keeps its session in an HttpOnly cookie that lasts
`ACCESS_TOKEN_EXPIRE_SECONDS` from sign-in (12 hours by default), then the
user signs in again. It is never renewed while it is used: whoever holds a
cookie could renew it, a stolen one included. For a homelab, a longer
session is reasonable:

```bash
ACCESS_TOKEN_EXPIRE_SECONDS=604800   # a week
```

**Sign out** ends that session on the server, not only in the browser: a
copy of its cookie stops working too, and your other devices stay signed
in. Changing the password signs every session out, the current one
included; so does **Sign out everywhere**. API tokens are not sessions and are not
affected — revoke them one by one.

## API tokens

Scripts, cron jobs and the [integrations](../README.md#integrations)
authenticate with a token instead of a session:

```bash
curl -H "Authorization: Bearer ipmz_…" https://ipmaze.example.com/api/sites
```

- **Personal tokens** (`ipmz_…`) — *Settings → Personal tokens*, as
  many as you like. *Create token* asks for its name (`prometheus`,
  `backup-cron`), [where it works](#where-a-token-works), whether it only
  reads or writes too, [when it expires](#when-a-token-expires) and
  [what it can reach](#limited-tokens). Its scope in the API:
  - `read` — can only read (`GET`); anything else answers `403`. The right
    one for a scraper, an inventory export or a backup.
  - `read-write` — acts as you. In a shared workspace it never goes beyond
    your role there: held by a `viewer`, it is still read-only.

  Whoever has a personal token acts as you, without your password or
  two-factor. The list shows when each one was last used (to the minute), so
  a token nothing uses any more can be revoked with confidence; rename and
  revoke it from the same place. A `read-write` token can also be made
  `read` there without a new token: the same token keeps reading, and every
  write it attempts is refused from then on. The scope never goes back up.
  A token that needs to write again is a new token, so a read-only one
  handed to a script you trust less can't quietly gain write access. It
  works in both authentication modes. It reaches your data, not your account:
  creating, listing or revoking tokens, changing the email, username or
  password, the two-factor settings, the passkeys, signing out everywhere or
  deleting the account need a browser session, and so does administering a
  workspace (members and roles, service tokens, deleting or converting it). A
  token that leaks with a script can't take the account or a workspace over.
- **Service token** (`ipmzt_…`) — created in a shared workspace's settings
  under *Service tokens*, in the same window: *Read* (the role
  `viewer` in the API) or *Read and write* (`manager`),
  [when it expires](#when-a-token-expires) and
  [what it can reach](#limited-tokens). It belongs to the workspace, not to a
  person, so it keeps working when people leave; this is the right token for
  an integration. The list shows when each one was last used.

A token — personal or service — is shown **once**, when it is created:
IPMaze keeps only a hash of it, so copy it then — a lost one is revoked and
replaced, never recovered. (Tokens created before that are hashed too and
keep working, but can't be shown again; a personal one from before several
tokens existed became one named `API token`, scope `read-write`.)

### Where a token works

A service token works in its own workspace. A personal one works in one of
these, chosen when you create it and changed at any time from the same place:

- **the workspaces you pick**, your personal one included. The token is
  refused in any other (`403`), those you join later too. When you leave one
  it is no longer in the list, and being invited back doesn't put it back.
  With none left the token works nowhere until you pick again;
- **every workspace**: your personal one, if you have one, and every shared
  one you belong to, now or later. Tokens made before there was a choice are
  this kind.

The choice only narrows: in each workspace your role there still decides what
the token may do. A script says which workspace it wants with the `X-Tenant-ID`
header, see [API](api.md#workspaces-in-the-api).

Converting your personal workspace into a tenant, or removing it, takes it off
the tokens kept to it: they don't follow the data into the tenant. When you
convert a tenant into your personal workspace, the tokens kept to that tenant
stop working there. If you already had an empty personal workspace, the tokens
that work in it reach the data that arrives.

### When a token expires

A token, personal or service, can have an expiry: 30 days, 90 days, a year or
a date you pick. In the web app it lasts until the end of that day, in your own
time zone. Without one it works until you revoke it. From 14 days before, the
list marks it.

While the token works you can move its expiry or take it off. Once it has
expired every call with it answers `401`, and it can only be deleted: more time
would bring it back to life wherever it was left. Create a new one instead.

### Limited tokens

A token can be limited to part of what you recorded: for an AI assistant, a
dashboard somebody else runs, or a script that changes one thing. When you
create it, say what it is for:

| Purpose | Reads |
|---|---|
| AI agent or assistant | the structure of the network, with made-up names; no notes, location, hardware identifiers, public addresses or passwords |
| Find a free address | networks, interfaces, VIPs and reservations: addresses only |
| Inventory for Ansible or SSH | hosts, networks, sites and labels, with their real names, and the hosts' SSH options |
| Monitoring | everything except pages, notes, location and passwords |
| Sync from another system (tokens that write) | names, notes, hardware identifiers, details and links, and writes them too; it creates records and never deletes one. Not the hosts' SSH options: a jump host there decides where a connection goes |
| Scanner (tokens that write) | nothing. It only sends what answered on your networks, for IPMaze to [compare](api.md#network-scans): it can't create, change or delete a record |
| Everything | all of it, Wi-Fi passwords included, and whatever IPMaze adds later: a token without limits |

Then change it as you like, one kind of information at a time: names, notes,
location, hardware identifiers, public addresses, Wi-Fi passwords, private
addresses, technical details, connections. Each is **No access**, **Read**,
**Write only** or **Read and write** (a token that only reads has the first
two). A name can also be replaced by an **alias** that is always the same for
the same record. The preview shows some of your own records as the token would
get them. **Advanced** has the same choice property by property, as a map or
as JSON.

- **Tokens from before this existed** are *Everything*: they keep doing exactly
  what they did, until you narrow them from the list.
- **You can change it later**, from the list: allow more, allow less, limit a
  token that had no limits, or take them off with *Everything*. The token
  stays the same, and the change counts from its next request.
- **What IPMaze adds later stays closed** to a limited token, until you
  open it.
- A hidden value is hidden wherever it would appear: at the other end of a
  cable, in the topology, in an export. Lists and searches don't give it away
  either.
- Totals are made of all the records: a token that reads how full a network is
  counts the hosts it can't see.
- An alias hides the name, not the machine: whoever knows your network may
  recognise a host by its role or its connections.
- Taking the database back to a version without this feature disables the
  limited tokens, so that they never become tokens that read everything.

For a token that writes:

- **Creating and deleting records** are two switches of their own, for each
  area. Deleting a record takes what it holds with it, hidden values included.
- **Write only** sets a value and never reads it back, not even its own. It
  can still find out that an address or a name is *taken*, because a
  duplicate is refused.
- **What a change does elsewhere counts too**: connecting a cable changes two
  ends, moving a VM to another node drops its bridges. The token needs to
  write all of it, or the whole request is refused.
- **A hidden value is never emptied by accident**: a request that would clear
  or drop a value the token can't read is refused.
- A person's token still never goes beyond their role in a workspace. Import,
  the Wi-Fi passphrase, the account and the administration of a workspace are
  closed to every limited token.

What a client gets is in [API](api.md#what-a-limited-token-gets).

### Service tokens kept to some sites

A service token can be kept to some sites, like
[a member](#access-to-some-sites): choose *Only these sites* when you create it
or later, from the list. *Wi-Fi passwords too* is off until you tick it.

- Both choices hold together: the sites say which records the token gets, its
  [limits](#limited-tokens) which properties of them. The preview shows the
  result of the two.
- The token of a [speedtest agent](../integrations/speedtest/README.md) or a
  [network scanner](../integrations/scanner/README.md) can be kept to its own
  site: it reports there and sees no other. It needs the manager role to report, so it can also edit what is at that site, the site's
  record included.
- A personal token has no choice of its own: it sees what its owner sees.

### Where a token is used from

The list says when a token was last used and **from which address**; open the
row for all of them, each with its first and last time. An address you have
recorded shows whose it is (a host, a virtual IP, an appliance, a site's public
address). One that isn't is marked *Not a recorded address*: worth a look, not
necessarily a problem.

- Refused requests count too.
- It is a list of addresses, not of calls: at most 50 for each token, kept as
  long as the audit log (`AUDIT_RETENTION_DAYS`).
- You see it for your own tokens, a workspace's admins for its service tokens.
- If every address is your reverse proxy's, IPMaze doesn't trust it yet: set
  `FORWARDED_ALLOW_IPS`
  ([behind a reverse proxy](installation.md#behind-a-reverse-proxy)).

## Shared workspaces

What you record lives in a workspace, and there are two kinds:

- your **personal workspace**: only you see it. An account has one at most,
  or none;
- a **tenant**, a shared workspace: people with a role each, service tokens,
  an audit log. You can belong to any number of them.

A new account chooses how to start at its first sign-in: a personal
workspace, a tenant, or neither for now. Skipping leads to a page with the
username to give to whoever invites you; an invitation by username appears
there. Someone who signs up from an invitation link is not asked: they start
in the tenant they were invited to.

You can change your mind at any time. The workspace switcher at the top of the
sidebar moves between your workspaces and creates new ones: *Create workspace*
asks whether it is a tenant or your personal workspace (you have at most one of
those). The same menu opens the
settings of the one you are in: *Manage tenant*, or *Manage workspace* on your
personal one. There, *Danger → Convert to tenant* turns your personal
workspace into a tenant with everything in it. *Settings → Profile → Default
workspace* picks the one that opens after login.

### The personal workspace is optional

| What happens | Your personal workspace |
| --- | --- |
| You convert it into a tenant | goes away; the new tenant becomes your default |
| You remove it (*Manage workspace → Danger*) | goes away; only when it is empty |
| You skip the choice at the first sign-in | is not there |
| You sign up from an invitation link, or accept one before choosing | is not there; that tenant is your default |
| You accept an invitation with an account you already use | stays as it is |
| You convert a tenant back | comes back, with the tenant's data |
| You leave your last tenant, or it is deleted | stays as it is |
| You create it, in the switcher | is there, empty |

While it holds data it is always there, so nothing you recorded can become
unreachable.

An account with no workspace at all is fine: it signs in, changes its settings,
answers invitations, and can create a workspace when it wants to. If every
tenant you belong to requires a two-factor you haven't turned on, a page says
so and lets you set it up.

Scripts that use your own API tokens without naming a tenant work in the
personal workspace. Once it is gone they get a `409`
([API](api.md#workspaces-in-the-api)).

### People and roles

In the workspace settings (*Manage tenant* in the switcher), an admin opens
*Members*, chooses *Add member* and invites people by username or email, each
with a role. Inviting by email needs email sending to be set up. Nobody joins
without accepting:

| Role | Can |
| --- | --- |
| `viewer` | see everything in the workspace, or [only some sites](#access-to-some-sites) |
| `manager` | also add, change and delete records |
| `admin` | also export and import, manage members and service tokens, read the audit log, rename the workspace |
| owner | an admin who can also delete the workspace, convert it to personal, and name or remove owners |

Whoever creates a workspace is its owner. A workspace can have several, all
equal, and always keeps at least one: the last owner names another before
leaving or taking a lower role. Only an owner changes the role of another owner
or removes one. To make somebody an owner, choose *Owner* as their role in the
member list; an invitation can't.

To delete a workspace, an owner types its name. It goes at once, for every
member.

#### Access that ends on a date

A viewer's or a manager's access can end by itself: after 30 days, after 90, or
on a date you pick. Choose it in the invitation, or later with *Access* in the
member list. It ends at the end of that day, in the time zone of your browser.

- Until then an admin can move the date or take it away. The member list shows
  it, in amber from 14 days before.
- The person reads the date in the invitation, in its email (there in UTC) and
  at the top of every page of the workspace.
- From that moment they are not a member any more. Their personal API tokens
  stop working in the workspace too; its service tokens keep working. The audit
  log records it within about an hour.
- To let them back in, send a new invitation.
- If the date of a pending invitation goes by, nobody can accept it: send a new
  one.
- An admin's access has no end date. Making somebody an admin or an owner takes
  their date away, and it doesn't come back if you lower their role later.

Members and invitations from before this was added have no end date.

> **Going back to an earlier version.** An earlier version doesn't know about
> end dates and would keep these people in for ever. So the database downgrade
> removes from the workspace every viewer and manager whose access has an end
> date, even one still to come, and deletes the invitations that carry one.
> Invite them again afterwards.

#### Access to some sites

A viewer or a manager can be kept to some sites: a colleague who looks after one
office, a supplier who needs one rack. Under *Can see*, choose *Only these
sites* in the invitation, or later with *Access* in the member list.

| They see | They don't see |
| --- | --- |
| the sites you chose, with their networks, hosts, appliances, cables, VIPs, reservations and public addresses | the other sites, and whatever is at no site |
| Wi-Fis, clusters, labels and meshes used there, only the part that is there | the rest of them, and those used only elsewhere |
| the names of those Wi-Fis; their passwords only with *Wi-Fi passwords too* | the Wi-Fi passwords otherwise, shown as hidden |
| themselves in the member list | the other members, the invitations, the service tokens, the audit log, the backup and the documentation pages |

- **A host at two sites** is shown to both, each with only the interfaces at
  their own site. An interface with no network says nothing about where it is:
  it is shown only when the whole host is at their sites.
- **Something at the other end**: a VPN to another site, or a cable to something
  they don't see, says that there is something, and not what. A port is never
  shown as free when it isn't.
- **Free addresses** count everything. An address held by something they can't
  see shows as taken, without saying by whom.
- **A [network scan](api.md#network-scans)** is compared with everything. A
  device recorded where they can't see is said to be one, without its name:
  never "not recorded". So whoever can send a scan can find out that a MAC
  address is recorded somewhere, but not on what or where.
- **A name that is taken** is refused like for anybody else, so they can find
  out that it exists somewhere.

A **manager** kept to some sites changes what is only at those sites:

- What is also at another site is read-only: a host with an interface
  elsewhere, a Wi-Fi used in two offices. Of such a host they can still change
  the interfaces at their own sites.
- A new host has to be at one of their sites from the start: they choose its
  network in the same form. A new Wi-Fi needs one of their networks, a new
  cluster a host or a VIP of theirs.
- The record of their own sites is theirs to edit, the public addresses
  included. They can't create a site, nor delete one of theirs.
- Labels and meshes are not theirs to create, edit or delete. They can use the
  ones they see.
- A change that would make something leave their sites is refused, and so is
  deleting something that is used where they can't see.

What else to know:

- The choice counts from their next request, in the app and with their personal
  tokens: a token never sees more than its owner.
- **Descriptions and notes are shown as they are written.** If the note of a host
  says "copy of the one at site-b", whoever sees that host reads it.
- What somebody already read, copied or saved offline can't be taken back. Their
  browser drops its offline copy of the workspace the next time it opens it
  online.
- When the last of their sites is deleted they see **nothing**, never
  everything. The member list says *No site left* until you choose again.
- With [encrypted Wi-Fi passwords](#encrypted-wi-fi-passwords), whoever gets the
  passwords still needs the passphrase.
- An admin sees every site. Making somebody an admin takes the limit away, and
  it doesn't come back if you lower their role later: choose the sites again.

[Service tokens](#service-tokens-kept-to-some-sites) have the same choice.

> **Going back to an earlier version.** An earlier version doesn't know about
> this and would show these people everything. So the database downgrade removes
> from the workspace every member kept to some sites, and deletes the
> invitations and the service tokens that are. Make them again afterwards.

#### Requiring two-factor in a workspace

In the workspace settings an admin can turn on *Require two-factor
authentication*. From then on a member with a local account can open the
workspace, its data and its settings, in one of two ways: with two-factor on in
*Settings → Security*, or in a session opened with a [passkey](#passkeys).
Otherwise the switcher shows it locked; leaving it is still possible. The admin
must meet the rule themselves before turning it on.

- It is how you signed in that counts, not having a passkey: with two-factor
  off, signing in with the password leaves the workspace locked. Adding a
  passkey opens it at once, in the session you add it from.
- A personal API token opens it only if its owner has two-factor on: a token
  carries no passkey.
- Accounts that sign in with single sign-on are trusted to the provider:
  two-factor is its business.
- Service tokens of the workspace are not people and keep working.
- Someone invited can still accept; the workspace stays locked to them until
  they meet the rule.

#### Invitations

An invitation is pending until the person accepts or declines it, and expires
after 7 days.

- **By username**, it is for that account. Its owner sees it in the workspace
  switcher: a badge, and a *Pending invitations* row at the top of its menu
  that opens a window with *Accept* and *Decline* for each one. With email
  set up it is also sent as a link to the account's address, and only that
  account can accept it.
- **By email**, the link sent to that address is the invitation: it never
  appears in anyone's switcher, even an account showing that address, because
  IPMaze doesn't verify the addresses people put on their accounts. Opening
  the link signed in joins that account; signed out, it also offers to create
  an account (local sign-in only). So inviting by email needs email set up —
  `SMTP_HOST` and `PUBLIC_BASE_URL` (see
  [`configuration.md`](configuration.md#email-smtp)); without it,
  invite by username.

The answer to an invitation never says whether the username or email exists.
The admin sees what they typed, in *Pending invitations*, until the person
accepts; only then do the person's name and email appear in the member list.
An invitation to a name nobody has just sits there and expires. An admin can
*Cancel* a pending invitation, or *Resend* it: inviting the same name again
replaces the old one with a fresh 7 days and a new email.

An invitation to an email address with no account lets that person create one
and join from the link, even with `REGISTRATION_ENABLED=false`; the email
field is fixed to that address. If another account already has the address,
the page says so first: sign in with that account, or confirm and the address
moves to the new one. The other account keeps working without an email, and
can no longer recover its password by email until it has a new one.

With SSO (`AUTH_MODE=oidc`), only people who already have an account can be
invited: an email with no account gets nothing, and the link never creates
one. An invited address still has to pass `OIDC_ALLOWED_EMAILS` to sign in.

The same page has the workspace's [service tokens](#api-tokens), its backup
and restore, and an **audit log** of who changed what, kept for
`AUDIT_RETENTION_DAYS` (90 days by default). A tenant can be converted back
into the personal workspace of an owner, if that one is empty.

## Deleting your account

*Settings → Profile → Delete account*. The first screen lists what goes and
what stays:

- your Personal workspace goes, with everything in it, and so do your API
  tokens and passkeys;
- a shared workspace where you are the last owner goes too, for every member,
  even if it has other admins. For each of these you choose: hand it over to
  another member, who becomes an owner at once (and stays one if you don't go
  on), or delete it with your account;
- a shared workspace with another owner stays, with what you created in it.

Export what you want to keep first (*Manage workspace → Backup*, or the button
next to each workspace that goes). Without [a wait](#the-wait-before-the-deletion) there
is no undo.

Then it asks for a confirmation at a time, only the ones your account has:

1. your current password; an account signed in through OIDC has none here and
   types its username;
2. a code from your authenticator app, or a passkey when that is the only
   second factor. A recovery code works in place of either;
3. a six-digit code sent to your email address, when
   [email is set up](configuration.md#email-smtp) and you confirmed the
   address. An OIDC account's address counts as confirmed: with
   `OIDC_PROFILE_EDITING_ENABLED=true` its user can change it in IPMaze, so
   there the code proves less.

A confirmation counts for that browser session only, for 15 minutes. If your
workspaces change before the last click, nothing is deleted and you see the new
list.

With OIDC, the account at the identity provider stays: signing in again creates
a new, empty one here.

Over the API, `GET /api/users/me/deletion` is the list and the confirmations,
`POST /api/users/me/deletion/proof` takes them one by one, and
`DELETE /api/users/me` takes the ids of the shared workspaces that go
(`{"workspace_ids": […]}`). It answers `200` when the account is gone, `202`
with the two dates when it is scheduled, and `DELETE /api/users/me/deletion`
cancels. They all need a browser session: an API token can't delete an account.

#### The wait before the deletion

With [`ACCOUNT_DELETION_GRACE_DAYS`](configuration.md#accounts-and-passwords)
set, a confirmed deletion waits that many days. You can also choose a day to keep using
the account until, up to 400 days ahead: for an account that is needed until a
known day, such as a handover. The wait starts on that day. The dates are fixed
when you confirm: changing the setting later moves nobody's.

- **Until the wait starts** everything works as before. You can't create a
  shared workspace meanwhile, nor convert one back into your personal one,
  since it would go with the account.
- **Then the account is suspended.** Signing in shows only the day it goes and
  how to cancel. Its API tokens answer `403` (`account_suspended`).
- **You can cancel until the last day**, with nothing to confirm. Everything is as
  it was: the data, the tokens, the workspaces.
- **At the end** the account is deleted within the hour. If IPMaze was off that
  day, it is when it starts again.

Your username and email address stay taken until then.

While you wait and still use IPMaze, the notice at the top names the workspaces
that go, and you can still make another member an owner. Once your account is
suspended you have to cancel the deletion first.

A shared workspace goes when the accounts of **all** its owners are going, with
the last of them. Its members get an email, when
[email is set up](configuration.md#email-smtp) and their address is confirmed,
and each of them can export it: with the workspace open, *Export* in the notice
at the top of the page, or *Manage tenant → Backup* in the switcher. Once its
last owner is suspended the workspace is read-only, for its tokens too (`403`,
`workspace_closing`). It stays if one of the owners cancels, or if somebody
becomes an owner meanwhile.

A database [restored from a copy](installation.md#backup-and-restore) brings back
the dates it had: an account that was waiting then, and whose day has passed, is
deleted at the start. To keep it, clear `suspended_from` and `delete_after` of
that user in the copy before starting.

## Encrypted Wi-Fi passwords

A workspace can keep its Wi-Fi passwords **end-to-end encrypted**, so that
whoever runs the server — or reads its database, a dump or a backup — can't
read them. It is meant for an instance you don't run yourself: you don't
have to trust its operator with your Wi-Fi passwords.

Switch it on from *Manage workspace → Wi-Fi passwords* (your personal
workspace) or *Manage tenant → Wi-Fi passwords* (a shared one, admins only).
You choose a **passphrase**, separate from your account password: the
browser derives a key from it (Argon2id), encrypts every Wi-Fi password of
the workspace with it (AES-256-GCM) and sends only the encrypted values. The
passphrase itself never leaves the browser. It follows the same length rule
as account passwords, and when `PASSWORD_BREACH_CHECK_ENABLED=true` the
browser checks it against Have I Been Pwned itself (only the first five
characters of its SHA-1 leave it, and never towards IPMaze).

- It is **all or nothing**: while it is on, every Wi-Fi password of the
  workspace is encrypted, and the API refuses one in clear (and the other way
  round while it is off) — from the web app, a script or an import.
- On the Wi-Fi pages, **Unlock credentials** asks the passphrase; the
  passwords stay readable in that tab until you close it or press **Lock**.
  While locked, a password shows as dots, the QR code is blurred, the printed
  poster leaves both out, and the edit form keeps the stored password.
- In a shared workspace, everyone who should read the passwords needs the
  passphrase: give it to them outside IPMaze. A manager who knows it can add
  and edit Wi-Fis; switching encryption on or off, changing the passphrase
  and resetting are for admins, from the web app only (never an API token).
- **A lost passphrase can't be recovered.** *Reset* is the way out: it
  deletes every Wi-Fi password of the workspace and switches encryption off;
  the Wi-Fis themselves stay.
- An export carries the encrypted passwords and what the browser needs to
  derive the key again; it restores only with the same passphrase.
- The browser offers this encryption only on a secure page: HTTPS, or
  `localhost`. On plain HTTP the buttons say so.

What it does **not** protect against: an operator who changes the web app
they serve you, to capture the passphrase as you type it — every web
application that encrypts in the browser has this limit. A weak passphrase
can also be guessed offline by whoever holds the database; pick a long one.
