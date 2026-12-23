# Public addresses

Issue: #610. Builds on #361 and #597 (Internet lines) and #528 (cloud sites).
Status: approved 2026-12-23. The interfaces and the tests are in `../plans/2026-12-23-public-addresses.md`.

## Intent

A public address can be written in four places today:

| Place | What it holds |
|---|---|
| `Site.public_subnet` | one IP or one subnet, typed by hand, meant as the main line's |
| `Uplink.public_address` | one IP or one subnet per Internet line |
| `Interface.ip`, `Vip.ip`, an appliance's management IP | an address on a public network registered in IPMaze |
| `Site.current_public_ip` | the last IP the speedtest agent saw |

They overlap, and some common cases fit none of them. Checked on a scratch database:

- a line with two public IPs: refused, a line takes one IP or one subnet;
- a cloud VM with a private IP and a public one mapped to it: refused (`ip_outside_subnet`); the way around it is an
  invented `/32` network and an invented second NIC;
- a VPS whose public IP sits straight on its NIC, with no network around it: refused (`ip_requires_network`), so the
  machine has neither an address nor a site;
- which address of a line's subnet goes to which machine, and an address kept at the provider for later: no place;
- the global search never finds a line's address;
- a site's page can print one address three times (header, tile, lines), and the page and the printed sheet disagree on
  which address is "the" public one.

After this work every public address is recorded once, in one list, and every page reads that list the same way.

## Goals

- One record per public address: on a WAN port, on a router host's interface, on any machine's interface (cloud,
  1:1 NAT), on a VIP, a whole subnet, or not assigned yet.
- One row per address in the UI, and one rule for the address a site is known by.
- IPv4 and IPv6 values, as both fields accept today.
- An upgrade that loses nothing and checks it before it ends. A backup made before or after always imports.

## Non-goals

- IPv6 on interfaces, VIPs and networks: its own issue.
- Port forwarding, NAT tables, firewall rules. An address is on one machine, or on the line's router.
- An address on an appliance other than the line's router. One more column if it is ever needed.
- Reading a cloud provider's API. Changing the speedtest agent.
- The Ansible / SSH inventory and the DNS sidecar: they keep using the interface's own address.

What would make it a failure: an address shown twice on a page; the agent's observation turned into a record without a
click; a value lost or rewritten by the upgrade.

## Approaches

| | Idea | Trade-off |
|---|---|---|
| A | A `public_ip` field on the interface, next to today's fields | Smallest change. Five places instead of four, nothing de-duplicated |
| B | A list of addresses next to today's fields, one reading rule on top | No API change. The old fields stay a second way to write the same thing |
| **C, chosen** | A table that replaces `Site.public_subnet` and `Uplink.public_address` | One truth. Needs a migration and changes two public API fields |

## 1. Model

Table `public_address`, scoped like every other resource (`user_id`, `tenant_id`, `created_by_token_id`, timestamps, in
`OWNED_MODELS`):

| Column | Meaning |
|---|---|
| `address` | one IP or one subnet, IPv4 or IPv6, normalised; a `/32` or `/128` is stored as the IP |
| `site_id` / `uplink_id` | where it comes in: a site, or one of its Internet lines. Exactly one is set (CHECK). A line's site stays derived: its appliance's; on a router host, the site of the interface's network, else the host's own |
| `interface_id` / `vip_id` | who has it. At most one is set (CHECK) |
| `description` | an optional note |

- On a line with nobody set: the line's router has it. On a site with nobody set: not assigned.
- A subnet can be on a machine too: a prefix routed to a VM.
- The machine may be at another site (a VPS that forwards one of its IPs to a machine at home). The address stays where
  it comes in, and its row says where the machine is.
- An interface with no network is at the site its public address comes in at: `derive_host_sites` counts that as its
  vote, for all five callers. That is what places a VPS that has nothing but its public IP.
- Deleting the site or the line deletes its addresses, as today. Deleting the machine or the VIP leaves the address,
  not assigned.

`Site.public_subnet` and `Uplink.public_address` go away (their two columns one release later, section 8).
`Site.current_public_ip` stays: it is an observation, never a
record.

## 2. Rules

1. **Once per site.** The same value can't be recorded twice at one site: 409, and the answer says where it already is.
   At another site it can (CGNAT and private WAN addresses repeat). A rule of the API, checked under a lock, not a
   database constraint: rows that repeat today survive the upgrade.
2. **It is a used address.** An IP inside a network registered at the same site counts there like any other owner: next
   free address, usage, the address list, the site overview (the four loaders) and the collision check, counted once.
   It takes a reserved address and consumes the reservation. An IP that is already another machine's own is refused
   (409), whichever of the two is written second. On the same machine it is one fact, shown and counted once: the
   interface or the VIP that has the address, or, for a line's address with nobody set, the line's router and the VIP
   of its pair. An interface that takes as its own IP an address recorded there on nobody and on no line gets it.
3. **One holder.** An interface or a VIP of the same scope. Not a member of a bond: the bond's own interface has it.
   Giving an address that is on another machine is a 409 from the interface or the VIP, and a move from the address
   itself.
4. Nothing else is judged after the write: moving a machine or a network never drops or moves an address.

## 3. API

- `/api/public-addresses`: list, create (201), update, delete.
- `public_addresses`, a list of values, on the line's PUT and on interface and VIP create / update. A write replaces the
  set, omitted keeps it.
  - On a line: a value recorded at the site on no line moves to it, with its machine and its note; one on another line
    is a 409; a value taken off is deleted.
  - On an interface or a VIP: a value it already has stays; one recorded at its site and on nobody is assigned to it;
    any other is recorded at its site (its network's, else its host's), on the line whose subnet contains it when
    exactly one does. With no site it is a 422, and the address's own
    endpoint, which takes the site, is the way. A value taken off stays recorded, not assigned.
- An address with host bits (`198.51.100.25/30`) is refused (422, the answer names the subnet and the IP it stands for).
  On a line the app makes two values of it on Enter; on a machine, which has one of the two, it asks for one or the
  other. The old fields and an old backup are split the same way.
- The two old fields follow `wifi_id` (#576): writes still accept them as a set of one. Reads return the list; a line's
  also keep `public_address` (the first value, or null), because the app refuses an answer without it and a tab opened
  before the upgrade stays on the previous version until its user accepts the new one.
  - Sent empty, an old field changes nothing. A script, or a browser still on the previous version of the app, no longer
    reads the value, would send it back empty and delete it.
  - With several addresses recorded it is a 409 that names the new field.
  - A value already recorded at the site is no change.
- The read models carry the composed list of section 4: the site overview whole, the host and appliance overviews their
  own addresses. A network's address list shows an address by who has it, as one of the kinds that exist today (not
  assigned = `reservation`) plus its `public_address_id`: a new kind would break the same open tab.

## 4. One reading rule

One function in the backend composes a site's list; the SPA never re-derives it.

- Rows: the recorded addresses, the site's registered public networks, the detected IP. Rows with the same value are one
  row that carries all the facts (line, machine, network, seen by the agent).
- An IP or a subnet inside another row's subnet is listed under it.
- Order: the lines by role; in a line what its router has, then what machines have, by value. Then what comes with no
  line: recorded and assigned, recorded and not assigned, the networks. Last the detected IP, when no row covers it.
- **The site's address** is the first recorded row, else the first public network, else the detected IP, with `+N` for
  the other rows at the top level (the detected IP never counts). The site card, the page header, the pickers, the
  drawings and the sheet all use it.
- "Public" network: not in `10/8`, `172.16/12`, `192.168/16`, `100.64/10`, `169.254/16`, `127/8`, `fc00::/7`,
  `fe80::/10`. A recorded address in one of these ranges (double NAT, CGNAT) is kept and marked "private".

## 5. UI

**Site page.** One section, "Public addresses", takes the place of "Internet lines" and of the "Public address" tile. The
header keeps the site's address to copy.

```
Home lab                                   ⧉ 198.51.100.24/30  +3

PUBLIC ADDRESSES                                            + Add
Fibra Uno · fiber · PRIMARY · 1000/300         gw-home · WAN 1  ›
  198.51.100.24/30
    198.51.100.25                              seen by the agent
    198.51.100.26   vm-mail · eth0             "outgoing mail"
Mobile Co · cellular · FAILOVER · No address · add
                                               gw-home · WAN 2  ›
No line
  203.0.113.50      vm-web · eth0
  203.0.113.51      not assigned               "for the new VPS"
  203.0.113.64/30   network · 2 in use                          ›
```

A site has one detected IP. When a row covers it, that row says so, as above; when none does, one dashed row closes the
section, with no heading of its own:

```
┄ 192.0.2.77        detected 5 min ago, not recorded     [Record]
```

- The router's page, appliance or host, draws the same section with its own lines only.
- Add / Edit is one short dialog: address, comes with (a line or none), on (a machine, a VIP or nobody), note. Edit and
  Delete are on the row. A viewer sees neither.
- A site with one line and one address is two rows. Groups with nothing in them are not drawn, "No line" is a heading
  only next to a line, and the detected row exists only with an agent's report (#190).

**Site card**: one line, the site's address and `+N`. **Site form**: "Public subnet (CIDR)" goes away.

**Line fields** (WAN port and router interface): the "Public address" text field becomes a list, like the DNS servers of
a network: type, Enter, a chip. Removing one that a machine has asks first.

**Interface and VIP forms**: an optional "Public addresses" field under the IP, the same list. It offers the site's
addresses nobody has, or takes a new one. Hidden on an interface with an Internet line: the line's list is that field.
The hint under it says, while typing: free, already on X, inside line Y's subnet, private. When nothing says the site (a
machine on no network) the field asks for it, and the form records the address through its own endpoint.

```
IP address           10.60.0.10            free on 10.60.0.0/24
Public addresses     [203.0.113.50 ×]      recorded here, not assigned
```

**Host page**: the answer box says both, `10.60.0.10 · public 203.0.113.50`, and so does the interface's row. The Hosts
lists show it next to the private one in the comfortable density. The VIP page does the same. `/gaps` no longer lists a
machine whose only address is public as one with no address or no site.

**Global search** finds any public address and opens the machine that has it, else the site.

**Infrastructure**: a line's cloud names the line's addresses; the sheet's "way out" uses the site's address and notes a
machine's public address on its row. Today the sheet prefers the detected IP to the recorded one: it stops doing so.

**Delete dialogs** of a line's owner (`LinesGoNote`) and of a site say how many addresses go with it and which machines
have one. An address's own dialog names the machine or the VIP that has it.

## 6. Speedtest agent

No change to the agent or to its two endpoints. What it reports is compared with the list when it is read:

- equal to a row, or inside a line's subnet: that row says "seen by the agent", no second row;
- in no row: one row apart, "detected, not recorded", with a button that opens the Add dialog with the address, and with
  the line when exactly one line's carrier is the provider the agent names. Never recorded by itself;
- in a cloud the agent sees only its own machine's address, so only that row is marked.

## 7. Export, import, demo

- A new list `public_addresses` in the document: each entry names its site or its line, and who has it. Exports no longer
  write the two old fields; imports still read them, by the same rules as the migration (one test runs both on the same
  values).
- The demo gets one example per case: several addresses on one line, one on a machine behind it, a cloud VM, a subnet, an
  address on a VIP, one not assigned, one on no line. Existing values stay as they are.

## 8. Migration

One Alembic revision after `e7c1b4d95a20`, one transaction. On PostgreSQL it locks `site` and `uplink` first.

A rolling update keeps the previous version serving until the new one is ready, on the migrated database. So the two old
columns stay for one release, with the values they had: without the columns every read of a site or a line would fail
there, and without the values a backup downloaded from it in those seconds would come without its addresses. Each has a
copy beside it (`public_subnet_was`, `public_address_was`) and a CHECK that the two say the same: an address changed by
the previous version fails where its user sees it, instead of landing where nobody reads it.

That version doesn't know the new table, so what it does to a whole scope would leave the addresses behind, or delete
them. On PostgreSQL, the only database two versions share, the migration adds triggers: a site or a line that changes
workspace takes its addresses along (a conversion), and deleting an account keeps the addresses it recorded in a
workspace. The next release drops the columns, the copies and the triggers.

1. Every line's address becomes a row on that line.
2. Every `Site.public_subnet` becomes a row. If it equals, holds or lies inside the address of exactly one of the site's
   lines, it goes on that line (and is not repeated when equal). Otherwise it goes on the site.
3. A subnet typed with a host part (`198.51.100.25/30`) becomes two rows: the subnet and the IP. An IPv6 or a private
   value is kept. A value that is not an address is kept as text, and reads don't break on it.
4. **Check**: every old value is found again among the new rows of its site or line. If one is missing the migration
   fails, the transaction rolls back and the database is as it was.
5. The two columns get their copy and their CHECK. The models no longer have them, and `alembic/env.py` names them
   as retired, or `alembic check` would ask to drop them.

The downgrade fills the old columns with everything they can say: a subnet and an IP in it go to the site and to its line,
or into one value (`198.51.100.25/30`). More addresses on one line or site, the machines that have them and the notes don't fit in
the old columns and are lost. The docstring says so.

## 9. Checks

- Migration on SQLite and PostgreSQL over a populated database (`test_migrations_keep_rows.py`): the demo, plus every odd
  value above; a failing check leaves the database untouched; down and up again. The previous version's queries on
  `site` and `uplink` still run on the migrated database.
- Import of an export from before #361, of today's demo and of a new one; export → import → export is identical.
- Each rule of section 2, also under concurrent writes; the old fields empty, and with zero, one and several addresses
  recorded; the four loaders agree on one network; a VPS with no network gets its site in all five places.
- The composed list, case by case: same value from two sources, nesting, order, `+N`, a line of a router with no site.
- Browser: a site with nothing, one line, many lines, a cloud site; phone width; a viewer; offline copy.
- The real speedtest agent against a local backend, with an IP service that answers: a recorded IP, one inside a subnet,
  an unknown one, one that changes, an IPv6 or broken answer; and with reporting off.
- Every check CI runs, before the push.

## 10. Build order

Commits on the same branch as the virtual router work, one pull request:

1. table, migration, rules, API, export / import, the old fields;
2. the composed list in the overviews, networks count the addresses;
3. section, dialog, forms, cards, search;
4. drawings and sheet;
5. demo, screenshots, docs, `llms.txt`, `CLAUDE.md`.

## Left to the builder

Names of the error codes and their six translations; how a line is referenced in the export; the colour of a public
address on a network's address map (the colour of who has it, no new hue); the exact wording of hints and dialogs.
