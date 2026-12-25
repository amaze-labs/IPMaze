# An access point uplinked over the air — design (#580)

## Why

An access point far from the switch often has no cable: its uplink is another
access point, over the air. IPMaze can only record a cable, so such an access
point reads "uplink not connected", the drawings leave it on its own, and the
path of its clients stops there.

## Goals

- An access point's uplink is a cable OR another access point, never both.
- Chains: ap-1 is cabled, ap-2 goes through ap-1, ap-3 through ap-2.
- Both ends say it, and the Infrastructure drawings follow it to the switch.

## Non-goals

- "Wireless, access point unknown": whoever records it knows the configuration.
- Signal, channel, backhaul speed, or which link is up right now: not
  recorded facts.
- A router with built-in Wi-Fi as the upstream: in IPMaze only an access point
  broadcasts. No longer so since #630: a router with an integrated access
  point can be one, see `2026-12-25-integrated-access-point-design.md`.

## Approaches

**A — a nullable self-reference on the appliance (chosen).**
`NetworkAppliance.wireless_uplink_id`, `ON DELETE SET NULL`. The link has no
port at the far end and no attributes of its own, so a column says all of it.

**B — a "radio" `ApplianceLink`.** Every reader of a link would have to cope
with an end that has no port. Rejected.

**C — a radio port on each access point.** It would count as a port of the
front panel, which it isn't. Rejected.

## Rules

- Only an access point has one, and only to an access point (422), or since
  #630 to a router with an integrated one.
- Never to itself (422), and never a loop, however long (409).
- The intrinsic uplink (port 0) takes a cable or this: whichever comes second
  is refused (409, nothing dropped behind the user). The access point's other
  ports are free to be cabled: what hangs on them goes through the air too.
- The upstream deleted, the uplink is not recorded again.
- The dialog offers the access points of the same site, as for a cable (#376);
  the API accepts any pair.
- Called "wireless uplink" / "over the air", never "mesh": in IPMaze a mesh is
  a VPN.

## Where it shows

- **Connect port**, on an access point's uplink: a third choice, "Access point,
  wireless"; each one offered says how it is uplinked itself.
- **The access point's page**: the answer sentence, the front panel (a dashed
  cell), the inspector, the Uplink section with the path to the switch, and —
  on the upstream — the access points behind it.
- **Appliances**: the card's uplink line.
- **Cabling**: the access point hangs off its upstream by a dashed line. One
  with something cabled to its own ports is a column, and so is every access
  point it goes through; the dashed line then runs between the columns.
- **Path**: a dashed hop between the two.
- **PoE**: an access point with a wireless uplink is powered by no port, and
  the page says so instead of "not cabled to a port".

## Read model and backup

- The overview carries `wireless_path` (the access points up to the cabled
  one, the nearest first), `wireless_path_peer` (where that one is cabled) and
  `wireless_aps` (the ones uplinked to this one, each with those behind it).
  All derived, nothing stored.
- `/api/topology` has one `wireless` edge per link, in the physical layer.
- Export / import: `wireless_uplink_ref` on the appliance; a document without
  it imports as before.
