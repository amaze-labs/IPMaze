# A router with an integrated access point: design (#630)

## Why

Many routers, the ones an Internet provider hands out above all, broadcast
Wi-Fi themselves. In IPMaze only an access point broadcasts, so whoever has
one must record a second device that doesn't exist, or leave its Wi-Fi
clients with no access point.

## Goals

- A router can be marked as having an integrated access point, with a switch
  in its form, and then broadcasts Wi-Fis and takes clients like any access
  point.
- It stays one device, one record, one box in every drawing.
- The front panel shows the radio, the same way on routers and access points.

## Non-goals

- Switches with a radio, and virtual routers with one.
- Bands, channels, signal, transmit power: not recorded today either.
- Changing the kind of an existing appliance: it stays immutable. Whoever
  recorded a router and a made-up access point moves the Wi-Fis by hand.

## Approaches

**A: an option on the router (chosen).** `NetworkAppliance.integrated_ap`, a
boolean, false by default. The kind stays `router`, so everything about
routers (WAN lines, gateway, pairs, layout) works untouched.

**B: a fourth kind, `router_ap`.** Every place that asks "is it a router"
would need a second answer, API clients included, and the kind can't be
changed: an existing router would have to be deleted and recorded again.

**C: two linked records, a router and an access point.** Two names, two
places in every list and count, a link to keep consistent, for one box.

How the panel shows the radio, chosen on prototypes: an orange circled Wi-Fi
icon on the panel's top right corner. Rejected: a pill in the port row (reads
as a port), a radio band under the ports, antennas above the panel.

## Rules

- `integrated_ap` is for routers only (422 `integrated_ap_router_only`), never
  a virtual one (422 `integrated_ap_virtual`), judged on the row the save would
  leave: one save can turn Virtual off and this on.
- "Does it broadcast" is ONE function, `broadcasts(appliance)`: an access
  point, or a router with `integrated_ap`. It replaces `kind == "ap"` where
  the question is about the radio: `wifi_ids` on create and update, the
  access points an interface joins, the host overview, the import, and the
  upstream of a wireless uplink.
- `kind == "ap"` stays where the question is about the box: the intrinsic
  uplink (port 0), PoE taken by the appliance, the empty panel, having a
  wireless uplink. A router with a radio has none of these.
- Turning it off removes the Wi-Fis it broadcasts. It is a 409 while an
  interface joins it by name (`ap_clients_pinned_wifi`, as today) or an
  access point is uplinked to it over the air (`integrated_ap_has_uplinks`).
  Clients that roam are left alone.
- An access point's wireless uplink may be a router with a radio. The #580
  design excluded it only because a router could not broadcast. The router
  has no wireless uplink of its own, so it ends the chain and no loop can go
  through it. It is held with the access points while an uplink is saved, so
  the radio can't be turned off meanwhile.

## Where it shows

- **Form**: a section "Integrated access point" with its switch, routers only,
  in the style of Virtual. On, it asks for the Wi-Fis. It and Virtual exclude
  each other: the one that can't be turned on says why.
- **Front panel**: the circled icon on the top right corner, across the
  border, on routers with a radio and on access points; never over a port.
  On the detail page it is a button: the inspector lists each SSID with its
  clients. Its tooltip and accessible name say the same. The legend gains
  "radio".
- **Card**: chips Router and AP, the SSIDs, the small icon on the small
  panel. An access point with only its uplink keeps no panel (#609).
- **Detail page**: the Wi-Fi clients count, "Broadcasts …" in the sentence,
  the Broadcasts and Wi-Fi clients sections; "over the air" uplinks behind it.
- **Appliances list**: the AP filter finds it too, and so does its count; it
  is sorted with the routers. The site page counts it once, as a router.
- **Connect dialogs**: offered wherever an access point is, for a client and
  as a wireless uplink.
- **Cabling**: the dashed Wi-Fi box with its clients inside the router's box,
  access points uplinked to it hanging off a dashed line. **Logical**: the
  circled icon on the router's disc and the SSIDs under its name. **Path**: a
  client's way goes through the router itself, with no hop after it that
  repeats it.

With the option off, a router looks and behaves exactly as today.

## API and backup

- `integrated_ap` on create, update, read and the overview; omitted on an
  update it is kept, omitted on create it is false.
- Export / import carry it on the appliance; a document without it imports as
  false, and the import applies the same rules.
- Migration: one column, `NOT NULL`, server default false. Nothing to
  backfill.

## Also in the same pull request

- Tests for every rule above, in both directions, import included.
- The text in English and the five translations.
- `docs/api.md`, `backend/llms.txt`, `CLAUDE.md` (domain model) and the note in
  the #580 design that this replaces.
- The demo workspace, made through the app: a new router with a radio, one
  client that joins it by name, one that roams, one access point uplinked to
  it over the air. README screenshots retaken where the new icon shows.
