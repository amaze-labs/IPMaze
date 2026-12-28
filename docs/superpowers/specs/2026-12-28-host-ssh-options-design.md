# SSH options of a host — design (#618)

## Why

`GET /api/inventory/ssh-config` writes `Host` and `HostName` for the hosts with
a label. The user, the port, the key or a jump host have to be added by hand in
`~/.ssh/config`, host by host, although they are facts about the host. The issue
asks for a textarea of key/value pairs, written in the file as they are.

## Goals

- SSH options recorded once on the host, written in the `ssh_config` file.
- The form stays as short as today for whoever doesn't use SSH.
- Nobody who can edit a host can run a command on the computer of whoever
  downloads the file.

## Non-goals

- Any other `ssh_config` option, options per label, or for many hosts at once.
- Private keys: IPMaze records where a key is, never the key.
- The Ansible inventory: unchanged.
- The "SSH" button on the host page: its own issue and PR, after this one. It
  has to quote a `DOMAIN\name` in the command, and offers no `ssh://` link for a
  user with a domain.

## Approaches

**A — a free textarea, written as it is.** What the issue asks for, and the
least work. But an `ssh_config` can run commands (`ProxyCommand`,
`LocalCommand`, `KnownHostsCommand`, `Match exec`, `Include`). In a shared
workspace a manager could run one on every member's computer, at the first
`ssh` after a cron job has fetched the file. Rejected.

**B — a textarea with a closed list of options, each value checked.** The same
way of typing the issue asks for. An option outside the list is refused, and
adding one later is a small change.

**C — one field per option.** Nothing to parse, but five more fields, a column
each, in a form that is already too long. Rejected.

**Chosen: B.**

## What can be written

One `<option> <value>` per line. The option's name is accepted in any case and
stored as below. Blank lines are dropped. `Option=value`, quotes and comments
are refused.

| Option | Value |
|---|---|
| `User` | a name, `name@domain` or `DOMAIN\name` (a server joined to a directory); each part letters, digits, `.` `_` `-`, first a letter, a digit or `_`; up to 128 in all |
| `Port` | 1 to 65535 |
| `IdentityFile` | a path that starts with `~/` or `/` (not `//`): letters, digits, `.` `_` `-` `~` `/`; may be repeated, up to 5 |
| `IdentitiesOnly` | `yes` or `no` |
| `ProxyJump` | up to 5 `[user@]host[:port]`, separated by commas with no spaces; the user a plain name (below), the port as above, the host made of letters, digits, `.` `_` `-` and never starting with `-` |

- Every option but `IdentityFile` appears once.
- Letters and digits are ASCII. No control characters and no `%`, `$`, quotes,
  backslashes or spaces in a value: `ssh` expands some of them.
- The one `\` or `@` of a `User` is the only exception, never first or last.
  `ProxyJump` takes a plain name only: `ssh` turns it into another command. A
  jump host that needs a domain user has it in its own `User`.
- At most 1024 characters in all.
- Nothing left after the blank lines: stored as NULL.

## Backend

- `Host.ssh_options`: nullable text, in the normalised form above. One migration
  that adds the column; the downgrade drops it. Existing hosts have NULL.
- **One rule**, `backend/ssh_options.py`: a function that takes the text and
  gives back the normalised one or an error. It is used by `HostCreate`,
  `HostUpdate` and the import, as a validated type like `HostRole`.
- `HostRead` and the host overview return it. On an update, omitted keeps it
  and `null` or an empty text clears it.
- **Errors** (422) name the line as typed: `ssh_option_malformed`,
  `ssh_option_not_allowed`, `ssh_option_value_invalid`, `ssh_option_repeated`,
  `ssh_options_too_long`. They never repeat a value, and an option's name only
  when it is made of up to 32 letters: somebody will paste a private key there
  by mistake. Today's 422 answer repeats the refused input
  (`validation_error_handler`, `backend/main.py`): for this field it doesn't.
- **The file**: after `HostName`, one indented line per option. The text is
  checked again when it is written: a line that doesn't pass (a row changed
  outside the app) is left out, with a `# skipped` comment that names the host
  and not the content.
- Export and import carry `ssh_options` on the host. A document without it
  imports as NULL; one with an option that isn't allowed is refused, like any
  other wrong value.

### What a manager can still do

Send a connection through a jump host or to another port. A manager can already
change the address, and `ssh` still checks the host's key end to end, so nothing
new is reachable. It goes in the documentation, not in a check.

## Frontend

As in the approved mockups (New host and Edit host):

- A row "SSH options (optional)" after Role, always closed at first, with Show
  and Hide. When the host has options the closed row says so.
- Open: a monospaced textarea, a line that says where the options end up, and
  one with the options allowed. Clear empties the box; nothing is saved until
  Save changes.
- The server's error is shown under the box and opens the row. The form has no
  second copy of the rules.
- Texts in English and in the five translations. No change to the other modals
  here: their new layout is a separate PR.

## Documentation and demo

- `docs/api.md`: the options, and which value wins. With `Include ipmaze.conf`
  first, as documented today, IPMaze's value wins over your own `Host *`; to
  override one, put your own `Host <name>` block before the `Include`.
  `IdentityFile` is the exception: `ssh` tries all of them.
- `backend/llms.txt`: the field and its closed list.
- Demo workspace: one host with several options and one with only a user, added
  through the app; then the small demo is cut again.

## Tests

- Every option: accepted, refused, normalised; repeated ones; the limits.
- Refused: `ProxyCommand`, `LocalCommand`, `KnownHostsCommand`, `Match`,
  `Include`, `Host`, in any case; a newline or a control character in a value;
  a value that starts with `-`; a pasted private key, whose text must not be in
  the answer.
- Create, update (omitted, `null`, empty), export and import, an older document.
- The file: the lines, a host with none (unchanged from today), a bad line
  written straight in the database.
- When `ssh` is installed, `ssh -G -F <file> <name>` reads the values back.
- In the browser: create, show, edit, clear, a refused option, on desktop and
  phone.

## Calls made here, to correct if wrong

- Until the SSH button's PR the options are seen only in Edit and in the file.
- Every member of the workspace reads them, viewers included.
