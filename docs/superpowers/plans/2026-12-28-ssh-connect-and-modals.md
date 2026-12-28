# SSH button and modals — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the `ssh` command on the host page, and every modal on one shell with four widths.

**Architecture:** the API derives the command from the checked options and gives it in the host overview; the SPA only shows it. The shell of `components/ui/Modal.tsx` changes once, then the long forms move to two columns, a few at a time.

**Tech Stack:** FastAPI, SQLModel, pytest; React 19, HeroUI 3, Tailwind 4, i18next.

**Spec:** `docs/superpowers/specs/2026-12-28-ssh-connect-and-modals-design.md`

## Global Constraints

- Branch `feat/host-ssh-options`. Conventional commits, `Refs #618` in each, no attribution trailer. No push.
- `AGENTS.md` in the root is not ours: never add it.
- Only invented data (`srv-01`, `10.20.0.11`, `bastion`, `CORP\alice`).
- Every text through i18next: English, and it / de / fr / es / pt. No hex colours; accent text is `text-link`.
- Fields, checks, texts, API calls and what a save sends stay as they are.
- After each frontend task: `cd frontend && npm run typecheck && npm run build`.

## Review Focus

1. A stored option changed outside the app holds shell text: no command, no link.
2. A bond's member form, a VM's host form, a read-only viewer: the new layouts keep each variant.
3. A nested editor (interface or label inside Edit host): Escape and the close button close only the top one, and nothing typed below is lost.
4. A long name, or German text, at 390 px: nothing overlaps the close button or widens the sheet.
5. A form that grows while open (line switched on, preview shown): the footer stays in view, the fields don't move sideways when the scrollbar appears.

---

### Task 1: the command in the host overview

**Files:** Modify `backend/ssh_options.py`, `backend/routers/inventory.py`, `backend/routers/host_overview.py`, `backend/llms.txt` if it lists the overview's fields. Test: the existing test files of the SSH options, the inventory and the host overview.

**Interfaces, produced:**
- `ssh_options.ssh_connect(stored: Optional[str], address: Optional[str]) -> SshConnect`
- `SshConnect(BaseModel)`: `command: Optional[str]`, `url: Optional[str]`, `unavailable: Optional[Literal["no_options", "no_address", "options_invalid", "user_only_in_file"]]`
- `first_own_address(interfaces, overlay_nets: set[UUID]) -> Optional[str]`, in `routers/_iface_order.py` or beside it: the body of `address` in `inventory._collect`, which then calls it
- `HostOverview.ssh: SshConnect`

- [ ] Write the failing tests, one row each (address `10.20.0.11`):

| stored | command | url |
|---|---|---|
| `User pi` | `ssh pi@10.20.0.11` | `ssh://pi@10.20.0.11` |
| `Port 2222` | `ssh -p 2222 10.20.0.11` | `ssh://10.20.0.11:2222` |
| `User alice@corp.example` | `ssh alice@corp.example@10.20.0.11` | null |
| `User CORP\alice` | null, `user_only_in_file`: OpenSSH 10.6 refuses a backslash in a user given on the command line | null |
| `ProxyJump bastion`, `User pi`, `Port 2222`, `IdentityFile ~/.ssh/lab` | `ssh -p 2222 -i ~/.ssh/lab -J bastion pi@10.20.0.11` | null |
| `IdentitiesOnly yes`, two `IdentityFile` | both `-i` in order, then `-o IdentitiesOnly=yes` | null |
| `User pi`, address `2001:db8::11` | `ssh pi@2001:db8::11` | `ssh://pi@[2001:db8::11]` |

  and: null options → `no_options`; options with no address → `no_address`; `User pi` + `ProxyCommand x`, `User $(id)`, `User pi;id` → `options_invalid`, `command` and `url` null. For every accepted value, `shlex.split(command)` gives back the arguments one by one, and no command holds a quote or a backslash.
- [ ] In the overview: a host with only a DHCP or a mesh address is `no_address`; one with a reserved address has it; the address is the one the `ssh_config` file writes for that host.
- [ ] Implement, run `uv run pytest -n auto` and `uv run alembic check` ("No new upgrade operations").
- [ ] Commit `feat: the ssh command of a host in the overview`.

### Task 2: the button

**Files:** Create `frontend/src/components/hosts/detail/SshConnect.tsx`. Modify `HostDetailHeader.tsx`, `src/api/schemas.ts` (`ssh` on `HostOverviewSchema`, with a default for an offline copy saved before), the `hosts` catalogs, `frontend/CLAUDE.md` (`/hosts/:hostId`), `docs/api.md` if it describes the overview.

**Interfaces, produced:** `SshConnect({ ssh, className })`.

- [ ] Build it as the spec's "Page" says, with `Button`, `Tooltip`, HeroUI's `Popover` and `CopyableBlock`. On a phone the actions wrap without shrinking the labels.
- [ ] Check in the browser: on, off for each reason, viewer, keyboard (the tooltip of the disabled button, Escape in the popover), copy, 390 and 1440, both themes.
- [ ] Commit `feat: connect to a host over SSH from its page`.

### Task 3: the shell and the sizes

**Files:** Modify `components/ui/Modal.tsx`, `components/common/ConfirmDialog.tsx`, every file that renders `<Modal`, `components/settings/SettingsTabs.tsx` if its height needs it, `frontend/CLAUDE.md` (the `Modal` bullet).

**Interfaces, produced:**
- `size?: "sm" | "md" | "lg" | "xl" | "search"`
- `ModalHeader({ icon?: LucideIcon, title, context, className, children })`
- `ModalSection({ icon?: LucideIcon, title, right, className, children })`
- `ModalColumns({ at: "sm" | "lg", className, children })`: two columns from 640 (`sm`) or 900 (`lg`)

- [ ] List first every `<Modal` with its old size and `fit`: `sm`, `md`, `lg` and `xl` change meaning, so typecheck doesn't find a forgotten one. Give each its size from the spec's "Sizes".
- [ ] Shell as in "The shell". Measure in the browser, on one modal that scrolls and one that doesn't: `right` of the last field = `right` of the last footer button = `right` of the close glyph, ±1 px, at 390, 768 and 1440.
- [ ] Icons for every header and section.
- [ ] Open every modal of the census, the ones not opened for the mockups too (Connect bond, Two-factor code, Recovery codes, Passkey, Unlock Wi-Fi passwords, Reserve an address, Invitations).
- [ ] Commit `fix: one shape and four widths for every modal`.

### Task 4: Host and Appliance

**Files:** `HostFormModal.tsx`, `ApplianceFormModal.tsx`, `ApplianceAddressesField.tsx`.

- [ ] Layouts of the spec with `ModalColumns at="lg"`. Variants to check: new and edit, physical and VM, a viewer, 1 and 12 interfaces, bonds; a switch, a router with a radio, an access point, a virtual router, an unmanaged one.
- [ ] Save each at 390 and at 1440 and read the row back.
- [ ] Commit `fix: lists beside the fields in the host and appliance forms`.

### Task 5: the two-column forms

**Files:** `NetworkFormModal`, `SiteFormModal`, `InterfaceFormModal`, `VipFormModal`, `AppliancePortFormModal`, `BondFormModal`, `MeshJoinModal`, `SettingsModal` and its panels.

- [ ] Layouts of the spec with `ModalColumns at="sm"`. Variants: a bond's member and a VM's interface, a line on an interface, a port turned into WAN and back while open, a bond on a host and on a switch, the site of a cloud provider, every tab of Settings.
- [ ] The workspace settings page, which shares sections with Settings, looks as before apart from the icons.
- [ ] Save each at 390 and at 1440 and read the row back.
- [ ] Commit `fix: two columns in the longer forms`.

### Task 6: documents and pictures

- [ ] `frontend/CLAUDE.md`: Settings (`lg`), the host and appliance forms, the port form.
- [ ] README screenshots that show what changed, from the demo workspace at 1440×900.
- [ ] Whole suite, `alembic check`, typecheck, build, `node scripts/i18n-coverage.mjs`.
- [ ] Commit `docs: the new modals and the SSH button`.
