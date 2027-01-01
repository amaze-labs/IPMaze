# In-line devices — design (#749)

Issues: #749, with #640 (patch panels and sockets), #653 (PoE injectors) and #651 (modems). Refs #580, #583, #742.

## Why

A cable often goes through something before it reaches the other device: a patch panel, a wall socket, a PoE injector. An Internet line goes through a modem or an ONT. IPMaze can't record any of them. Recorded as a switch, a patch panel breaks the connection in two; an access point behind an injector reads as not powered; the page of a WAN port can only say that no cable to the modem is recorded.

## Goals

- Record what sits in the middle of a connection, and which connections go through it.
- A cable still connects two devices, and everything that reads a cable today keeps working.
- See how many positions of a patch panel or a socket are free.
- An injector counts when IPMaze says how a device is powered.

## Non-goals

- The position in the rack, labels on the positions, spare cables with nothing at one end.
- Where an injector gets its own power.
- Coax as a connection type: that cable is between the modem and the provider, and the line's kind (`cable`) already says it.
- A management address on a modem or an ONT, in the first version.

Known limit, for the documentation: a socket patched to the switch with nothing plugged into it shows as free.

## Approaches

**A. Rows that say what a cable passes through (chosen).** A table for the devices, and one for the steps of a cable. The cables stay as they are, so a reader that doesn't know the steps is still right. The database keeps one cable per position, and removes the steps with the cable.

**B. A list in a JSON column of each cable.** Less to write, but nothing stops two cables from taking the same position, and deleting a device means going through every cable.

**C. An appliance with a front and a back port, and a cable on each side.** Every reader of a cable (the overviews, PoE, speed, the drawings, Path, the inventories) would have to walk through it to find the device at the far end.

## The devices

`InLineDevice`, table `in_line_device`, an owned resource like the others (`OWNED_MODELS`).

| Field | |
|---|---|
| `kind` | closed: `patch_panel`, `wall_socket`, `poe_injector`, `surge_protector`, `modem`, `ont` |
| `name` | required, unique in the workspace among the in-line devices, like an appliance's |
| `site_id` | required; the devices of a deleted site go with it |
| `model`, `description` | optional |
| `positions` | how many cables can go through it, 1 to 144; 1 unless said |
| `poe_standard` | an injector's only (422 on another kind): the ports' closed set, null = not recorded |

- `positions` can't go below the highest one in use (409).
- The site and the kind can't change while something goes through it (409).
- Deleting one in use is allowed: its steps go, the cables stay. The web app says how many cables go through it first.

## The steps

`InLineStep`, table `in_line_step`. No owner columns: a step is its cable's, scope included.

| Field | |
|---|---|
| `device_id`, `position` | the primary key, so one cable per position; CASCADE with the device |
| `appliance_link_id`, `host_link_id`, `uplink_id` | exactly one is set (a CHECK); CASCADE with it |
| `step` | the order along the cable; gaps are fine, a deleted device leaves one |

The order is stored from the end the row starts at: `port_id` of an appliance link, `interface_a_id` of a host link, the port or the interface of a line, towards the provider.

Rules, once, in `routers/_in_line.py`:

- Only a connected cable or a recorded line has a path. Disconnecting removes the path, and its positions are free again.
- A device is on a path once (422), and a path has at most 16 steps.
- A device with one position needs no number. With more than one the number is required (422): choosing the first free one would record something nobody said.
- A position in use is a 409 that names the device and the position, not who uses it.
- A modem or an ONT goes on a line only, an injector on a cable only: on a line, what it would power isn't recorded. Patch panels, sockets and surge protectors go on both.
- A cellular port's line has no path, because the modem is the port. The port can't become cellular while its line has one (409).
- The web app offers the devices of the same site; the API takes any of the workspace, as for a wireless uplink (#580). Moving an appliance to another site therefore judges nothing.
- A write holds the ends as today, then the cable, then the devices by id, and only then checks.

## PoE

What powers a device is the supply nearest to it. From the end that takes PoE, walk the path outwards: the first injector is the supply, with its standard; with none, it is the far port, as today.

- `poe_state` doesn't change: it gets the injector's standard in place of the port's. An injector with no standard recorded powers the device and is never called short.
- The port at the other end powers nothing then: its `poe_out` is null, and the device isn't in its count.
- The end that takes PoE says which injector it is: `poe_injector` (`id`, `name`, `poe_standard`), null without one.

Derived at read time, never stored. The expected speed of a cable doesn't change.

## The API

- `GET` / `POST /api/in-line-devices`, `GET` / `PUT` / `DELETE /api/in-line-devices/{id}`.
- `in_line_devices` in `GET /api/counts`, for the menu.
- `GET /api/in-line-devices/overview`, narrowed to one with `device_id`: each device with its site, `used`, and what goes through each position in use (the two ends of the cable, or the line and its port, and the whole path).
- `path` on the two requests that connect a cable, optional: `[{device_id, position}]`, from the port or the interface in the URL outwards.
- `PUT /api/appliances/{id}/ports/{port_id}/link/path` and `PUT /api/interfaces/{id}/link/path` replace the path of a cable; an empty list removes it. The interface's route works on either kind of cable.
- `path` in the `PUT` of a line replaces it; omitted or null keeps it.
- Connecting two bonds records no path: each cable gets its own afterwards.

Every read gives the path **as seen from the end that is read**, so the server turns it round for the other end. A step is `{device_id, name, kind, position}`, with `position` null on a device that has only one: what is read can be sent back as it is. It is in the appliance overview (`ports[].path`, `ports[].uplink.path`), the host overview (`interfaces[].path`, and the line's), the site overview's `uplinks`, and the cable edges of `/api/topology`.

## Who sees what

- Scope and roles as for any resource. Limited tokens: a new area for the devices; a path needs the area and the property that covers its cable or its line. How a device is powered is now made of the injector's standard too, so a limited token that read it needs the new area as well.
- The gate on a save (#742) judges a step by its device and by its cable: somebody kept to one site can't take a device of theirs away from under another site's cable.
- For the access limited to some sites (#742): a device follows its own site. A step at a hidden site keeps its place in the path and is empty, with its fields in `_withheld`: the web app shows "another site". With one between a device and the first injector that is seen, how the device is powered isn't said. In a visible device, a position used by a hidden cable counts as in use, and nothing more is said.

## Export, import, upgrade

- `in_line_devices` in the document, and `path: [{device_ref, position}]` on `appliance_links`, `host_links` and `uplinks`, in the stored order. An import can store a host link the other way round (the ids are new): it turns the path round too.
- The import applies the rules above. A document without these keys imports as before.
- One migration, two new tables, nothing else changes. While an upgrade is running on PostgreSQL, the version before doesn't know the tables: triggers carry the devices along when it converts a workspace or deletes an account, as for the documentation pages (#639). A device follows its site. The next release drops them.

## The web app

The screens are the 13 frames of the proposal, redrawn on the app of 2026-12-31.

- **In-line devices** in the menu, after Appliances: the list, the form, and a page for each with its positions and what goes through them.
- **Connect**: an optional "Passes through" step, with the free positions of the devices of the site. **Edit path** changes it without disconnecting.
- **Port and interface**: the path under "Connected to", and next to each device in the lists. A line shows its modem instead of "no cable to the modem recorded".
- **Search** and the links of the documentation pages (`ipmaze:in-line-device/<id>`) know them.

**Drawings, Cabling only.** Logical, Path and Sheet don't change.

- A patch panel is drawn once, with its positions, below the switches. What goes through it hangs below the panel; what is connected directly stays above.
- Cables go down at right angles, each on its own lane, and the devices stand on two staggered rows.
- Every other device is a tag on the cable, or on the line. So is a panel of another site, with the site's name.
- Each box writes its whole path (`sw-office 4 → pp-office 3 → socket-desk 1`), because a dense drawing can't be followed by eye alone.
- A site with no path draws exactly as it does today.

## Order of the work

The web app never reaches `main` before the API it needs: everything stays on the branch until step 5 works.

1. This document.
2. The Cabling drawing, on overview data with a `path` added by hand.
3. The new pages, on the shapes above.
4. Tables, migration, rules, routes, export and import: **after #742** and the change to the API calls, which touch the same reads and the same migrations. The read shapes above are checked again then.
5. Connect, the port and interface panels, PoE.
6. Internet lines: modems and ONTs.
7. Demo workspace and its small copy, screenshots, `llms.txt`, `docs/`, the nine languages.

## Done when

- [ ] Two cables on one position, two saves at once: one is refused
- [ ] The same path reads correctly from both ends, for each kind of cable
- [ ] Disconnecting frees the positions; deleting a device leaves its cables
- [ ] An access point behind an injector reads as powered, and the switch doesn't count it
- [ ] A workspace with paths survives export and import, host links included
- [ ] Workspaces without in-line devices look and draw as before
