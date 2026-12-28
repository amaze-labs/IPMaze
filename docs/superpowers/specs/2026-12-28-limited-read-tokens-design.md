# Limited read tokens: design (#688)

## Why

A read token reads everything in its scope: Wi-Fi passwords, notes, the
coordinates of a site, MAC addresses, public addresses. A script that looks
for a free address, or an AI agent asked how the network is laid out, needs
almost none of it, and what an agent has read may leave the house with it.

Today the only choice is `read` or `read-write`. This adds what a read token
may see, down to the single property.

## Goals

- One token, one set of limits: each property is shown or hidden. A name has
  a third state, alias: a neutral replacement such as `host-7f3a91c2`, the
  same every time, so that devices can still be told apart.
- A guided way to set them (what is the token for?) and an advanced one (a map
  of the properties, or JSON), over the same limits.
- What the limits don't name is hidden, a field of a later version included.
- The client can tell "hidden" from "empty".
- An existing token keeps reading what it reads today.

## Non-goals

- Limits by record ("only this site"). A workspace is the border for that.
- Limits on a read-write token: it would have to write what it can't see.
- An allowlist of endpoints, and kinds of token defined by the host. Both fit
  on top of this and are a second step.
- Cleaning free text. A description or a page is shown or hidden as a whole:
  a shown one may name anything.

## Approaches

**A: one filter on the way out, driven by a table of every field (chosen).**
The routes stay as they are. A limited token is let through only to the routes
the table covers, and their answer is rewritten before it leaves. One place to
read, one to test, and a field nobody classified is hidden. It costs a second
pass over the JSON, for these tokens only.

**B: each route hides its own fields.** Cheaper to run, but there are some 50
read routes with 76 models and 729 fields: one forgotten `if` is a leak, and
every new route is another chance to forget.

**C: ready-made scopes (`read:hosts`, `read:networks`).** What other tools do,
and simple. It can't say "the hosts, without their notes and MAC addresses",
which is what the issue asks for.

## The limits

    {
      "version": 1,
      "areas": {
        "networks": {"show": ["subnet", "vlan"]},
        "hosts": {"show": ["kind", "role"], "alias": ["hostname"]}
      }
    }

Stored as JSON on the token, `user_api_token.limits` and `tenant_token.limits`;
NULL is a token without limits, what every token is after the upgrade. An area
that isn't named is off. Limits that can't be read hide everything.

There are 13 areas: sites, networks, hosts, interfaces, appliances, ports,
lines, wifis, vips, reservations, groups (clusters and labels), overlays,
pages. Each property is of one of nine kinds, what the guided view shows:
names, notes, location, ids (hardware identifiers), public (public addresses),
secrets (Wi-Fi passwords), private (private addresses), details, links
(connections). The list is in the backend only (`backend/token_limits.py`),
and the web app asks for it with `GET /api/token-limits`.

## Rules

- **Read tokens only**: a personal one with scope `read`, or a workspace's with
  role `viewer`. Limits on any other are a 422 `token_limits_read_only`, and so
  is raising the role of a limited one.
- **Limits can be changed at any time, both ways**, from a browser session
  only: the token stays the same, and its next request follows them. A token
  can never change its own. The scope still only goes down (#386).
- **Unknown is refused when written** (422 `token_limits_unknown`), as is an
  alias on what isn't a name (`token_limits_alias`), and limits that show
  nothing (`token_limits_empty`).
- **A route that isn't covered is closed**: 403 `limited_token_route`, decided
  when the token is resolved, before anything is read. The account and the
  workspace's administration (`/api/users/me`, `/api/tenants/…`) are never
  covered.
- **An area that is off is a 403**, `limited_token_needs`, on its own routes:
  an empty list would say that there is nothing.
- **A hidden field is `null`** and its name is in `_withheld`, a list on the
  object that holds it; an object with nothing hidden has none. So a field that
  the schema calls required can be `null` for these tokens.
- **An alias is not announced** in `_withheld`: the client gets a name to use.
  It comes from a hash of the record's id. A name that isn't recorded stays
  `null`.
- **Who did it is never shown**: `user_id`, `tenant_id`, `created_by_token_id`,
  `updated_by`, `exported_by`. `id`, `created_at` and `updated_at` always are.
- **A value is hidden wherever it appears**: the same property governs the
  hostname in `/api/hosts`, at the far end of a cable and in the topology.
- **A name built from a hidden value is hidden.** An unnamed interface is
  called `VLAN 20`, by its subnet or by the end of its MAC (#201): each needs
  its own property as well as the interface's name.
- **A list doesn't tell by its order.** A list with something hidden in it is
  ordered by what is left, the ids first: many are sorted by name.
- **A search doesn't tell either.** A filter on a hidden property
  (`external_source`, `site_id`) is a 403 `limited_token_needs`.
- **Which addresses are taken is a property of its own**, `networks.addresses`:
  the address rows say that `10.20.0.7` is taken by a host, and which one only
  if the token reads that host's address too.
- **Text has no place for `_withheld`**: the two inventories and the metrics
  need every property they print, or answer 403 `limited_token_needs` with the
  missing ones.
- **A limited export is not a backup.** An area that is off is `null`; the
  document's `$schema` is `ipmaze-limited-export-v1`, which the import refuses.
- **A public address is one wherever it is typed.** An IP or a subnet that is
  public by its value follows the "Public addresses" switch in every field: an
  interface's own IP, a network's subnet, a gateway. The inventories leave out
  a host whose address is hidden that way.
- **Who has a public address** needs `lines.public_addresses` and the property
  of what holds it (`interface_id`, `port_id`).
- **The gateway's own address row** disappears without `networks.gateway`; an
  address that somebody recorded there stays, like any other taken one.
- **The next free address** needs the gateway and the DHCP range: the answer
  says where they are.
- **What is derived says what it is made of**, on purpose: the usage counts
  every record, and a host's or a line's site comes from its addresses.
- **An error keeps its code and loses its sentence**: `params` could name a
  hidden record.
- On an update an omitted `limits` leaves them as they are, `null` takes them
  off: the token reads everything.
- **A downgrade disables the limited tokens**: the version before knows no
  limits, and would let them read everything.
- In a workspace the export was for admins already, so no `viewer` token gets
  one, limited or not.
- Creating a token with limits, and every change to them with what they were
  before, are in the audit log.

## Purposes

| Purpose | Reads |
|---|---|
| AI agent or assistant | every area; names as aliases; no notes, location, hardware identifiers, public addresses or passwords |
| Find a free address | networks, interfaces, VIPs, reservations: addresses and technical details only |
| Inventory for Ansible or SSH | sites, networks, hosts, interfaces, VIPs, clusters and labels; no notes, location, hardware identifiers, public addresses |
| Monitoring | everything but pages, notes, location and passwords |
| Everything | no limits: what a read token reads today |

A purpose is only a starting point. The token stores the limits, not the
purpose: a later version that changes one changes no existing token.

## Where it shows

- **New token** (Settings, and a workspace's service tokens): the guided view,
  with the purposes, the nine kinds and a preview of one of the person's own
  records as the token would get it. The preview is the server's answer
  (`POST /api/token-limits/preview`, browser session only), not a copy of the
  rules in the web app.
- **Advanced**: the map (areas by kinds, one square per property, with a search
  by property name) and the same limits as JSON. On a phone the map is one area
  at a time.
- **The token list** says what a token reads, and what a read token reads is
  changed from there, in the same view.

## Tests

- Every field of every model that a covered route returns is in the table, and
  every route behind `get_context` is covered or closed by name.
- The demo workspace is filled with a mark of its own in every hidden value;
  each covered route is called with tokens that hide one kind at a time, and no
  mark may be anywhere in the answer: body, text or error.
- The lists have the same order whatever the hidden names are.
