# Where a token is used from: design (#688)

## Why

A token says when it was last used, not from where. If one leaks, nothing shows
it: a stolen token looks just like the script it was made for. The audit log has
the address of a workspace's writes only, never of a read or of anything
personal.

## Goals

- Each token says the address of its last call, and which addresses it was used
  from, with the first and the last time.
- An address that is recorded in IPMaze is shown with whose it is.
- A token polled every few seconds doesn't turn reads into writes.

## Non-goals

- A log of every call.
- Refusing calls by address, and warnings about a new one. Both can be built on
  this.
- Unknown or revoked tokens: there is no token to show them on.

## Approaches

**A: one row per token and address (chosen).** Small, and it answers the
question: was it used from somewhere else?

**B: only the last address, on the token.** One column, but the script's next
call hides the stranger's.

**C: every call in the audit log.** Complete, and thousands of rows a day for
one monitoring token.

## The data

`token_address`: the token (a personal one or a workspace's, exactly one, gone
with it), `ip`, `first_seen_at`, `last_seen_at`; unique per token and address.

## Rules

- **Every call that a valid token makes counts**, a refused one included: a read
  token that tries to write from elsewhere is what one wants to see.
- **`last_seen_at` is written at most once a minute per address**, like
  `last_used_at`. A new address is written at once.
- **At most 50 addresses per token**: the one unused for longest goes first, from
  the network that has the most (an IPv6 /48 is one network), so a caller with
  endless IPv6 addresses never pushes the others out.
- **Kept as long as the audit log** (`AUDIT_RETENTION_DAYS`, 90 days).
- **Whose it is** is worked out when read, never stored: the interface, virtual
  IP or appliance with that address in the scope of the token's list, or the
  site with that public address. More than one match says how many.
- **Who sees it**: the owner of a personal token, the admins of a workspace for
  its service tokens; a browser session only.
- **Behind a reverse proxy** the address is right only if `FORWARDED_ALLOW_IPS`
  names the proxy; otherwise every call seems to come from the proxy. The list
  says so with a link to the guide.

## Where it shows

"Last used 3 minutes ago from 203.0.113.40" in the token list, and the addresses
when the token is opened. One that isn't recorded in IPMaze is said to be so: a
hint, not an alarm.

## Tests

- Two addresses within the same minute are both recorded; the same address twice
  in a minute writes once.
- The oldest address goes at the limit, and after the retention time.
- Deleting the token or its owner deletes the rows.
- Another member, a manager and any token get nothing of a workspace's list.
