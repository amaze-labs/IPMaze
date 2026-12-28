# SSH button on the host page, and one shape for every modal

Same branch and pull request as the SSH options (#618,
`2026-12-28-host-ssh-options-design.md`). Mockups approved on 2026-12-28.

## Why

- The SSH options are seen only in Edit and in the downloaded file. Whoever
  opens a host wants to connect to it.
- The modals grew one by one: eight widths, a close button that lines up with
  nothing, fields that end before the footer's buttons, and 12 of 38 that
  scroll although the screen has room beside them.

## Goals

- From a host's page, the exact `ssh` command in two clicks.
- Four widths, each with a reason; the long forms use the width.
- Every modal works at 390, 768 and 1440 px, in both themes, in six languages.

## Non-goals

- A terminal in the browser, keys or passwords, an SSH button in the lists.
- New fields, or a change to what a form saves, checks or asks. Where a mockup
  and the code differ on a field, a text or an action, the code is right: the
  mockups decide place, width and hierarchy.
- The print portals (`.print-only`): only the modals around them change.

# Part 1 — SSH button

## Approaches

- **A — the SPA builds the command.** No API change, but the rule on what is
  safe would exist twice, and the frontend has no test runner.
- **B — the API gives the command (chosen).** The overview read model carries
  it, made by `backend/ssh_options.py` from the lines that pass the closed list.
  One rule, tested. A command that is pasted in a shell is as delicate as the
  `ssh_config` file.

## API

`HostOverview.ssh`, always present, derived, never stored or exported:

| Field | Value |
|---|---|
| `command` | the command, or null |
| `url` | an `ssh://` link, or null |
| `unavailable` | null when there is a command, else `no_options`, `no_address`, `options_invalid`, `user_only_in_file` (checked in this order) |

- Address: the one the `ssh_config` file uses (the first static or DHCP-reserved
  one, not on a mesh, in the host's own order). One function for both.
- `options_invalid`: at least one stored line no longer passes. No command is
  made from the others: without its `ProxyJump` it would go somewhere else.
- Order: `ssh -p <Port> -i <IdentityFile>… -o IdentitiesOnly=<yes|no>
  -J <ProxyJump> <target>`. What isn't recorded isn't written.
- Target: `user@address`, or the address alone. Nothing is quoted, because the
  other accepted values have no character a shell reads; `~/` must stay unquoted.
- `user_only_in_file`: the user is a `DOMAIN\name`. OpenSSH 10.6 refuses a
  backslash in a user given on the command line, in every form (`user@host`,
  `-l`, `-o User=`, `ssh://`); the same user in the `ssh_config` file works. So
  there is no command, and `User` still accepts it.
- `url`: `ssh://[user@]address[:port]`, an IPv6 address in brackets. Null when
  the user has a domain (`alice@corp.example`), or with an `IdentityFile`,
  `IdentitiesOnly` or `ProxyJump`: a link can't carry them, and would connect
  in another way than the command.

## Page

- `HostDetailHeader`: "SSH", `outline`, `sm`, terminal icon, first of the
  actions. Not a write: viewers have it, and it works on the offline copy.
- On: a popover "Connect over SSH" with the command in a `CopyableBlock` and,
  only with a `url`, a link "Open in terminal".
- Off: disabled, with the reason in a tooltip that is reachable with the
  keyboard:
  - `no_options`: "No SSH options on this host. Add them in Edit."
  - `no_address`: "This host has no fixed address."
  - `options_invalid`: "An SSH option isn't valid. Check them in Edit."
  - `user_only_in_file`: "SSH takes a DOMAIN\name user only from the ssh_config
    file."

# Part 2 — Modals

## Approaches

- **A — change only the widths.** Small, but the long forms stay long.
- **B — one shell, four sizes, new layouts for the long forms (chosen).** What
  is common changes once in `components/ui/Modal.tsx`.
- **C — turn the long forms into pages.** Another way of working, and the
  update gate and the nested editors rely on modals.

## The shell

| `size` | Width | For |
|---|---|---|
| `sm` | 448 | questions, up to three fields |
| `md` (default) | 576 | short forms, one column |
| `lg` | 768 | two columns; one below 640 |
| `xl` | 1024 | lists beside the fields, previews, the panel; one column below 900 |

`search` (640) is the one exception, for the global search. The old names go.

- **Phone**: a full-screen sheet; with `fit` a card, for a question or a form of
  up to five fields that can't grow past the screen.
- **Edges**: one 24 px edge (20 on a phone) for the header, the fields, the
  footer's buttons and the close glyph. A scrollbar never moves the fields:
  they end where the footer's last button ends, with and without one.
- **Close**: a 14 px glyph, stroke 1.75, right edge on that line, centred on the
  title's line; the target stays at least 32 px (40 on a phone).
- **Header**: `icon` in a neutral 40 px box (radius 12, hairline, 18 px glyph),
  12 px, then the title over the context. Hairline under it and above the
  footer.
- **`ModalSection`**: optional `icon`, 14 px, muted, before the heading. On a
  page (`OnPageContext`) it shows the same way.
- Icons are neutral, `aria-hidden`, and the ones the app already uses for the
  same thing (sidebar, `lib/hostRoles.ts`).
- Two columns come from one class or component of the shell, not from a grid
  per form. The DOM order is the reading order on a phone: left, then right.

## Sizes

- **xl**: Host, Appliance, Panel layout, Print Wi-Fi poster, Print label. All
  sheets.
- **lg**: Network, Site, Interface, VIP, Port on an Internet line, Bond, Join /
  edit a mesh, Settings, Show Wi-Fi to join. All sheets.
- **md**, sheet: Wi-Fi, Cluster, Mesh, Mesh member, Set up the line, Delete
  account. Card: Label, Virtual port, Connect port, Connect interface, Connect
  bond, Public address, a port with no Internet line.
- **sm**, card: confirmations, Mesh route, Create tenant, Convert to tenant,
  Two-factor (set-up, code), Recovery codes, Passkey, Unlock Wi-Fi passwords,
  Reserve an address, Invitations.

Edit port is `lg` for a WAN port and `md` for any other: the role is in the
form, so the width follows it. Virtual port keeps one column.

## New layouts (left | right)

- **Host**: hostname, description, labels, type and role, cluster, placement,
  SSH options | Interfaces, Bonds, the preview. New host: the inline interface
  on the right.
- **Appliance**: name and site, model, description, the switches, placement of a
  virtual one, the Wi-Fis | Addresses, management MAC. "Edit layout" at the left
  of the footer.
- **Network**: subnet and description on top; Addressing | Placement.
- **Site**: name, description, colour, look | Location, Uplink; the speedtest
  agent full width below.
- **Interface**: Addressing | name, MAC, PoE, the Internet line switch; its
  fields full width below when on.
- **VIP**: hostname, description, cluster | Address.
- **Port, WAN**: name and number, media and speed, role and PoE | Internet line.
- **Bond**: name and mode, network, IP | Members, with today's controls.
- **Mesh join**: the mesh on top; Routing peers | Exposed.
- **Settings**: rows with the action at the right end, the passphrase fields
  side by side. Its height stays fixed.

A form too long for its columns scrolls in its body; columns never scroll on
their own.

## Calls made here

- No separate issue: the commits refer to #618, as the work is one pull request.
- Part 1 is `feat:`, the modals are `fix:` (nothing new can be done with them),
  so the release is a minor one either way.
- The README screenshots that show a modal or the host page's header are taken
  again from the demo workspace.
