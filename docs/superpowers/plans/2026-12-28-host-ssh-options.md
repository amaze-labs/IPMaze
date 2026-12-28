# SSH options of a host: implementation plan

**Goal:** record a closed list of SSH options on a host and write them in the
`ssh_config` file IPMaze generates.

**Architecture:** one module, `backend/ssh_options.py`, normalises and checks
the text. The CRUD models and the import use it as a validated type; the
inventory uses it again when it writes the file. The SPA has one textarea and
shows the server's error.

**Tech stack:** FastAPI, SQLModel, Alembic; React 19, React Hook Form, HeroUI 3,
i18next.

**Spec:** `docs/superpowers/specs/2026-12-28-host-ssh-options-design.md`. Read
it first: the table of accepted values is there and is not repeated here.

## Global constraints

- Branch `feat/host-ssh-options`, `Refs #618` in every commit, conventional
  commits, no co-author or "generated with" line. Never push.
- Invented data only (`srv-01`, `10.20.0.0/24`, `bastion`).
- No other modal, page or width changes: the new modal layout is another PR.
- No "SSH" button on the host page: another PR.
- `AGENTS.md` in the root is somebody else's: leave it untracked.

## Review focus

Each has its test in the task named.

1. Text pasted from Windows (`\r\n`), or indented as in a real `ssh_config`:
   accepted and normalised (task 1).
2. A `Host srv-01` line pasted with the rest: refused, naming its line (task 1).
3. A client that doesn't know the field updates a host: the options stay
   (task 2).
4. A Unicode line separator (`\u2028`, `\x85`, `\x0b`) inside a value: refused,
   never a new line in the file (task 1).
5. An error while the row is closed: the row opens and shows it (task 4).

## Task 1: the rule

**Files:** create `backend/ssh_options.py`, `backend/tests/test_ssh_options.py`;
modify `backend/api_errors/validation.py`.

**Produces:**
- `SSH_OPTIONS_MAX = 1024`
- `SSH_OPTION_NAMES = ("User", "Port", "IdentityFile", "IdentitiesOnly", "ProxyJump")`
- `normalize_ssh_options(text: Optional[str]) -> Optional[str]`: raises
  `invalid(code, …)`; lines joined with `\n`, no newline at the end; None when
  nothing is left.
- `safe_ssh_option_lines(stored: Optional[str]) -> tuple[list[str], bool]`: the
  lines that pass one by one, and whether any was left out. Never raises.
- Five error codes: `ssh_option_malformed` (`line`), `ssh_option_not_allowed`
  (`line`, `option`, `allowed`), `ssh_option_value_invalid` (`line`, `option`),
  `ssh_option_repeated` (`line`, `option`), `ssh_options_too_long` (`max`).

- [ ] Write the tests. Accepted: every option; `port 2222` → `Port 2222`;
  `IDENTITIESONLY Yes` → `IdentitiesOnly yes`; `"  User pi\r\n\r\n\tPort 22\r\n"` →
  `"User pi\nPort 22"`; `alice@corp.example`; `CORP\alice`; five `IdentityFile`;
  `ProxyJump alice@bastion:2222,gw.example`; `""`, `" \n "` and `None` → `None`.
  Refused, each with its code and line (blank lines count): `ProxyCommand`,
  `LocalCommand`, `PermitLocalCommand`, `KnownHostsCommand`, `Match`, `Include`,
  `Host`, `ForwardAgent`, in lower case too; `User=pi`; `User`; `# note`;
  `User "pi"`; `User -oProxyCommand`; `User a@b@c`; `User a@b\c`; `User @a`;
  `User a\`; `User пи`; `Port 0`, `65536`, `22x`, `٢٢`; `IdentityFile id_rsa`,
  `//host/x`, `~bob/x`, `~/a b`, `~/%h`, `~/$X`; `ProxyJump -x`, `a@b@c`,
  `CORP\alice@bastion`, `a, b`, `a:0`, six hops; `IdentitiesOnly maybe`; two
  `User`; six `IdentityFile`; 1025 characters; `User pi` followed by each of
  `\x00 \x0b \x85 \u2028 \r` and `ProxyCommand x`.
- [ ] A test that an unknown name longer than 32 or with anything but letters
  gives `ssh_option_malformed` with no `option`.
- [ ] `safe_ssh_option_lines("User pi\nProxyCommand x\nPort 22")` →
  `(["User pi", "Port 22"], True)`.
- [ ] Run them: they fail. Implement. Match with `re.fullmatch` and explicit
  ASCII classes, never `\d`, `\w` or `splitlines()`. Run again: they pass.
- [ ] Commit `feat: a closed list of SSH options for a host`.

## Task 2: the host

**Files:** modify `backend/models.py` (`HostBase`, `HostUpdate`),
`backend/routers/hosts.py` (`_serialize_host`, `create_host`),
`backend/routers/host_overview.py` (`HostOverview` and where it is built),
`backend/routers/transfer.py` (`HostIn`, the export's `hosts`, the import's
`Host(…)`), `backend/main.py` (`validation_error_handler`); create one Alembic
migration and `backend/tests/test_host_ssh_options.py`.

**Consumes:** `normalize_ssh_options`. **Produces:** `ssh_options` (string or
null) on host create, update, read, overview, and on a host of the export.

- [ ] Write the tests. Create and read back normalised; update omitted keeps,
  `null` and `""` clear; refused on create, update and import with the same
  code; export → import round trip; a document without the key → null; another
  workspace never sees it.
- [ ] A test that posts a text with `-----BEGIN OPENSSH PRIVATE KEY-----` and a
  marker string on create, update and import: 422, the marker is not in the
  answer nor in the captured logs. The handler replaces `input` with `"…"` in
  every entry whose `loc` contains `ssh_options`; other fields are unchanged.
- [ ] Run them: they fail. Implement with a validated type next to `HostRole`,
  so the length error is `ssh_options_too_long` and not pydantic's. The
  migration only adds a nullable column, in batch mode; the downgrade drops it.
- [ ] Run the new tests, `alembic check`, an upgrade / downgrade / upgrade.
- [ ] Commit `feat: SSH options on a host`.

## Task 3: the file

**Files:** modify `backend/routers/inventory.py` (`ssh_config`, its docstring),
`backend/tests/test_inventory.py`, `docs/api.md`, `backend/llms.txt`.

- [ ] Write the tests. The host's options, indented by 4 spaces, right after
  `HostName`; a host with none is written exactly as today; a bad line put in
  the database directly is left out, the rest of the host stays, and the header
  has `# skipped: srv-01 (an SSH option that is not allowed)` without its text;
  the Ansible inventory is the same with and without options.
- [ ] A test that runs `ssh -G -F <file> srv-01` and reads back `user`, `port`,
  `identityfile` and `proxyjump`, with `CORP\alice` too; skipped when `ssh` is
  not installed.
- [ ] Run them, implement with `safe_ssh_option_lines`, run again.
- [ ] Documentation as in the spec's "Documentation and demo", the jump host
  note included.
- [ ] Commit `feat: write the SSH options in the ssh_config file`.

## Task 4: the form

**Files:** modify `frontend/src/api/schemas.ts` (host, create, update, overview),
`frontend/src/components/hosts/HostFormModal.tsx` (`FormValues`, `emptyForm`,
`fromHost`, `buildPayload`, after the Role field); create
`frontend/src/components/hosts/SshOptionsField.tsx`; texts in `hosts.json` and
`errors.json` of the six languages.

`SshOptionsField` props: `value: string`, `onChange(v: string)`,
`error?: string`. It owns the open / closed state: closed at first, opened by
Show or by a new `error`.

- [ ] Row after Role. Closed: chevron, `SSH options`, `(optional)`, `Show`, and
  the number of options when there are some. Open: `Clear` (only with text) and
  `Hide`, a monospaced textarea of 4 rows with spell check, autocorrect and
  capitalisation off, then two muted lines: `One per line, added to this host in
  the ssh_config file of its labels.` and `Allowed: User, Port, IdentityFile,
  IdentitiesOnly, ProxyJump.`
- [ ] A real button with `aria-expanded` and `aria-controls`; the error tied to
  the textarea with `aria-describedby` and `aria-invalid`.
- [ ] The server's `ssh_option…` error goes under the textarea and opens the
  row, through the way the form already handles API errors
  (`lib/mutationErrors.ts`); it goes away on typing.
- [ ] Every place that builds a full host payload keeps `ssh_options` (search
  for `parent_host_ids` in `frontend/src`): an update must never clear it by
  mistake.
- [ ] `npm run typecheck` and `npm run build`. In the browser at 1440 and 390
  wide, on a throwaway database and account: create with options, edit, Clear,
  a refused `ProxyCommand` with the row closed again before saving.
- [ ] Commit `feat: edit a host's SSH options`.

## Task 5: the demo, and everything once more

- [ ] Rule 5 of the root `CLAUDE.md`: import the demo in an empty workspace of
  an account named `demo`, set through the app the four options `User`, `Port`,
  `IdentityFile`, `ProxyJump` on one host of `Home lab` that the small demo
  keeps, and only `User` on another; export, replace the file. The diff must
  show only `ssh_options` and the export's own date. Then
  `cd backend && uv run python -m tests.small_demo`.
- [ ] `uv run pytest -n auto`, `alembic check`, frontend typecheck and build.
- [ ] Commit `docs: SSH options in the demo workspace`.
