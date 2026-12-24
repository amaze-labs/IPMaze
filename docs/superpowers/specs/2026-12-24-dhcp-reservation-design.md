# DHCP reservations — design

Issue: #607. Status: approved.

## Why

Many people give a device a fixed address on the DHCP server instead of on the
device. IPMaze can't say so. The choices are `static` (with a warning when the
address is in the pool, "the DHCP server may lease it") and `dhcp`, which
carries no address. A reservation recorded as `static` looks like a mistake,
and nothing tells which addresses in the pool will stay put.

## Goals

- Record that a host's or VM's interface is on DHCP and always gets the same
  address, and which one.
- Tell a reservation from a static address and from a dynamic lease: in the
  form, on the network page, on the host page, in the API.
- A dynamic DHCP interface still never carries an address.

## Not in this change

- Appliances (switches, access points, routers): their management address is a
  separate field. It can follow later.
- Reading reservations from a DHCP server, or writing them to one.
- Recording the current lease of a dynamic client.

## Approaches

1. **`static` plus a "DHCP reservation" switch.** No client breaks, but the
   form says Static for a device that is set to DHCP. Rejected for that.
2. **`dhcp` with an optional address.** Reads right, but "`dhcp` never has an
   `ip`" stops being true, so a script could write a lease down as if it were
   fixed, and every count of dynamic clients needs a second condition.
3. **A fourth value, `reserved` (chosen).** Each value keeps one meaning and
   one rule. The form still shows three modes. The cost: a client that filters
   on `static` skips reservations until it is updated.

## The rule

`Interface.addressing` becomes `static` / `dhcp` / `reserved` / `none`:

| value | network | ip | who sets the address |
|---|---|---|---|
| `static` | needed for an ip | as today | the device |
| `dhcp` | required | forbidden | the server, and it can change |
| `reserved` | required | required | the server, always the same one |
| `none` | optional | forbidden | nobody |

- It is checked in `validate_interface_placement`, shared by interfaces and
  bonds. A missing address is a new 422, `reserved_requires_ip`.
- The address obeys what a static one does: in the subnet, unique in the
  network, not the gateway. It uses up an IPMaze reservation on that address.
- It may be inside or outside the pool, or on a network with no pool recorded:
  servers differ on where reservations go.
- `reserved` is only ever explicit. Omitting `addressing` infers `static` or
  `none`, as today. On an update that omits it, a new `ip` keeps `reserved`,
  and clearing the `ip` is refused, like giving one to a `dhcp` row.
- The MAC stays optional.
- A bond's device can be `reserved`: editing the bond keeps it while the bond
  has an address (#552 did this for `dhcp`).
- Where a DHCP interface keeps a network from being a mesh, a reserved one
  does too.

The column already holds 8 characters, so there is no schema migration.
Existing rows stay as they are: nothing guesses that a static address in the
pool is a reservation.

## Reading it

- `GET /api/networks/{id}/addresses`: a new `addressing` on host rows, null on
  the others.
- `GET /api/networks/usage`: a new `dhcp_reserved`, the part of `hosts` that is
  reserved. `hosts`, `used`, `free`, `dhcp_clients` and `next_ip` keep their
  meaning: a reservation is an allocated address, already taken out of the
  pool's free leases.
- The host, Wi-Fi and appliance overviews carry the new value as is.
- Export and import carry it. An older version refuses a document with it.

## The UI

Mockups: "Prenotazione DHCP (#607)" on the design canvas, frames 1 to 4.

- **Interface form and the new host's rows**: Mode stays Static / DHCP / No
  address. With DHCP a second choice, Lease: Dynamic / Reserved. Dynamic locks
  the address field; Reserved requires it. The hint under Mode gives way to
  the one under Lease.
- **Address hint**: the pool is never mentioned for a reserved address, since
  inside and outside are both right. It reads "free" like any other, and the
  errors (taken, gateway, outside the subnet) stay. A static address in the
  pool keeps the warning.
- **Address map**: a reserved cell is a host-green triangle over what the cell
  would be without it: the DHCP pool's colour inside the pool, the free colour
  outside. The legend shows the triangle over the free colour, slightly larger
  than the other swatches so it reads.
- **Usage bar**: reserved hosts are their own segment and count.
- **Address table and readout**: a "+ DHCP" chip next to HOST, like "+ GW"; the
  readout says "DHCP reservation". The note under the table says that only
  dynamic leases are left out.
- **Host page**: the Addressing column says "DHCP reservation".
- Texts in all six languages. "DHCP reservation" is always written whole where
  there is room, because a plain "reservation" already means an address kept
  for later (#246).

## Who has to follow

- The MazeDNS integration and the Ansible / ssh_config inventory publish the
  first `static` address: they take `reserved` too, because it doesn't move.
- An app tab still running the previous version doesn't know the new value and
  fails to read a page that has it, until it accepts the update prompt. This is
  the case for any new value of a closed set.
- Documents: `backend/llms.txt`, `docs/api.md`, the MazeDNS README and the
  addressing rule in the `CLAUDE.md` files.
- The demo workspace gets a reservation inside the pool and one outside it,
  added through the app; a README screenshot that shows them is retaken.

## Tests

- Create, update and import: each row of the table, accepted and refused; the
  inference left as it is; clearing the address refused.
- A collision with a reserved address, and the gateway.
- Bond edited, and its device still `reserved`.
- Usage: `dhcp_reserved` inside and outside the pool, and
  `used + free + dhcp_free == usable`.
- Export and import round trip; inventory and MazeDNS publish the address.
- The forms, map and table in a browser, light and dark, desktop and phone.
