# Limited write tokens: design (#688)

The second step of `2026-12-28-limited-read-tokens-design.md`: the same limits,
for what a token changes.

## Why

A script that keeps host descriptions in step needs `read-write`, and with it
can delete a site or change a Wi-Fi password. A read token can be cut down to
the single property; a write token can't be cut down at all.

## Goals

- Each property is closed, read (R), written (W) or both (RW), on its own.
- Creating and deleting a record are switches of their own, per area.
- A refused request changes nothing.
- What the limits don't name is closed, a route or a field of a later version
  included. A token without limits works as it does today.

## Non-goals

- Limits by record ("only these hosts"): every list, link and count would have
  to be filtered by them. A separate issue.
- Import, the Wi-Fi vault, the account and the administration of a workspace:
  closed to every limited token.
- Changing the scope or the role of a token. `read` never becomes `read-write`
  (#386).

## Approaches

**A: check the fields of the request against the same table, before the route
runs (chosen).** The updates are sparse, so the fields that were sent are the
ones that change. One place to read and to test, next to the one that already
filters the answers. Routes that do more than write fields need a row of their
own in the table.

**B: a check in each route.** It knows exactly what is about to change, but
there are more than 70 write routes: one forgotten check is a hole.

**C: write by area only (`write:hosts`).** Simple, but a token that may write a
description could also change the hostname, which is what this is about.

## The limits

    {
      "version": 1,
      "areas": {
        "hosts": {
          "show": ["hostname", "description", "role"],
          "write": ["description", "role"]
        },
        "wifis": {"show": ["ssid"], "write": ["password"]},
        "reservations": {
          "show": ["ip", "note", "network_id"],
          "write": ["ip", "note", "network_id"],
          "create": true, "delete": true
        }
      }
    }

`write`, `create` and `delete` stand next to `show` and `alias`; left out, they
are closed. The version stays 1: the release before refuses every write of a
token with limits, so a downgrade closes, never opens.

Eight properties are worked out by IPMaze or reported by an agent, and can't be
written: `sites.current_public_ip`, `sites.public_ip_updated_at`,
`sites.speedtest`, `sites.speedtest_server`, `networks.addresses`, `networks.usage`, `hosts.site_id`,
`lines.site_id`.

## Rules

- **Only a token that can write** has them: scope `read-write`, or role
  `manager` in a workspace. On another one they are a 422.
- **Every field that was sent must be writable.** One that isn't refuses the
  whole request, 403 `limited_token_write`, with all the missing ones in
  `needs`. It is decided when the token is resolved: the route never runs.
- **A field counts because it was sent, not because it differs**: "nothing
  would change" would tell the value.
- **Write only**: the token sets a value and never reads one, not even the one
  it has just written. The answer to a write is filtered like any other.
- **A read answer sent back never destroys anything.** The `null` of a withheld
  property is refused (422), and so is a record's own alias as its name. So a
  write-only property can be replaced, never emptied.
- **Creating** needs the area's `create`, and W on every field that was sent.
  A required field without W makes creating impossible: the window says so.
- **Deleting** needs the area's `delete` and nothing else. It takes what the
  record holds with it (a host's interfaces), hidden values included, and the
  window says that next to the switch. One exception: a line removed on its own
  with public addresses the token doesn't read is refused, 422
  `limited_token_empties`, unless the request keeps them (`keep_addresses`).
- **A write that also changes something else needs that too**: recording an
  address as the gateway needs W on `networks.gateway`; a cable needs W on
  `ports.links`. So does what a write drops: moving a VM off a node takes its
  bridges, making an appliance virtual takes its panel.
- **A stored value isn't copied to where it can be read**: a write that copies
  one needs R on it (the stored management address recorded as the gateway, a
  route that takes its network's subnet).
- **A withheld public address is never emptied**, 422
  `limited_token_empties`: a token that can't write it can't clear it by
  leaving it out, nor send an appliance's list of addresses while it is in
  there. Replacing a single one stays allowed to who writes it.
- **A list never takes the place of one that is hidden**, 422
  `limited_token_empties`, for the public addresses of a line, an interface, a
  VIP or an appliance, the ranges of a virtual network and the networks a
  gateway is the way out of; the same for the single public address or subnet of
  before #610. It is refused whatever was sent, also when nothing would be lost:
  the answer would tell what is recorded. So is moving a public address off a
  holder the token doesn't read and write, and giving a site an icon in place of
  such a photo, or a photo in place of such an icon.
- **The nodes a VM may run on and the one it runs on need each other**: each
  can take the other away, and so can turning a host virtual or physical, or
  moving a node to another cluster.
- **A public address is one wherever it is typed**, as when reading: writing
  one in any field needs W on `lines.public_addresses`.
- **A write route that isn't in the table is closed**, 403
  `limited_token_route`.
- **The limits change both ways**, from a browser session only. Every change is
  in the audit log with what they were before.

## What it can't prevent

A 409 says that a value is taken. A token that writes an address without
reading it can find out which ones are in use, one request at a time. It is the
price of refusing duplicates; the documentation says so next to write only.

## Purposes

"Sync from another system" is new: it reads and writes names, notes, hardware
identifiers, details and links, creates records and deletes none. The other
purposes stay read only.

## Where it shows

The window of the read limits, with None / Read / Write / Read + write in place
of a switch: by kind in the guided view, by property on the map and in the JSON.
The mark of a property has two halves, left reads and right writes, so that the
state never depends on colour alone. The token list says what a token reads,
what it changes, and whether it creates or deletes.

## Tests

- Every write route behind `get_context` is in the table or closed by name, and
  every field of its body belongs to a property.
- For each route and each property: the request without W is a 403 and the
  database is the same before and after.
- For each property that is write only: its value is in no answer, the one to
  its own write included.
- An answer read with limits and sent back as it is never empties a value.
