# Every address of an appliance

Issue: #624. Status: approved 2026-12-24.

## Intent

A router is the gateway of every network it routes, `.1` in each. An appliance could record one address, its management
one, so the other networks said "no owner recorded", their gateways looked like nobody's, and the logical drawing left
them without a router as soon as the site had a second one.

After this work an appliance records every address it has, and each one makes it the owner of that address wherever the
management address does.

## Model

One table, `appliance_address`:

| Column | |
|---|---|
| `network_id`, `ip` | the primary key: an IP has one owner in its network |
| `appliance_id` | `ON DELETE CASCADE`, like `network_id` |
| `port_id` | optional, `ON DELETE SET NULL`: a port removed leaves the address |

- The management address stays in `network_appliance` (`management_ip`, `management_network_id`, each optional on its
  own). A further address always has both a network and an IP.
- No owner columns: the scope is the appliance's, so a workspace converted, moved or deleted takes nothing extra.
- Whether an address is its network's gateway is derived from `Network.gateway`, never stored.
- No rule on the kind: a switch that routes has them too. An unmanaged appliance has none.

## Rules

- `addresses` in the create and update bodies is the whole set: sent, it replaces; omitted or null, it keeps.
- Inside the subnet, never the network's own address or its broadcast, never on a mesh, free against every kind of
  owner, both ways. The gateway is allowed; a reservation is consumed; the port is one of the appliance's.
- What is judged is the state the save would leave, so one save can swap the management address with a further one. An
  address the appliance already had is not judged again.
- The management address keeps its own, looser check: it may be the network's own address, as before.
- `record_as_gateway` on an address (`management_record_as_gateway` for the management one) writes it as its network's
  gateway in the same transaction, only where none is recorded. A recorded one is never rewritten: 409.
- On import a duplicate, a port of another appliance or an address on an unmanaged appliance refuses the document; an
  address outside its subnet is a warning and is kept, as for every other owner.

## Drawings

`routerOf` looks for the appliance with a further address on the network's gateway first (matched by network and IP),
then goes on as before. A switch that holds a gateway keeps its place under the router it is cabled to, and the
networks it routes are in a card of their own with its name. A path goes to the router that holds the gateway when the
cables reach it, else to the nearest one.

## Upgrade

Additive: one empty table. The version before keeps serving on the new schema without knowing it, so what its deletes
take or leave is the foreign keys' work. The downgrade drops the table, and the further addresses with it.

## Not done

- An address with no network, and a MAC per address.
- MazeDNS names an appliance by its management address only: which of a router's addresses a name should give is a
  choice of its own.
