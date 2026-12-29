# The same subnet in two places

Issue: #724. Refs #466, #542, #717. Out of scope, still open: #647, #675.

## Why

Private ranges repeat: `192.168.1.0/24` is at two houses, `10.0.0.0/24` in two virtual networks that never meet. IPMaze refuses the second one, because a subnet is unique in the whole workspace. The records hang on a network's id, not on its subnet, so nothing but that rule stands in the way.

## Approaches

1. **Unique in its place, checked in code under the site's lock** (chosen). One rule for Personal and a workspace, and rows recorded before the rule never block an upgrade.
2. Unique indexes on (site, virtual network, subnet). Enforced by the database, but a workspace may already hold a duplicate (its rule was only ever a check), and the migration would stop the instance from starting.
3. No rule, only a warning. A subnet typed twice at one site is nearly always a mistake, and every "which network is this address in" at that site would have two answers.

## The rule

A site network's **place** is the virtual network it names (`cloud_network_id`), else its site. The subnets of a site that name no virtual network share one place, at a cloud site too: not recorded is not "another one".

| | |
|---|---|
| Same subnet at two sites, cloud or not | allowed |
| Same subnet in two virtual networks of one site | allowed |
| Same subnet in a virtual network and at the same site with none recorded | allowed |
| Twice in one virtual network, or twice at one site with none | 409 `subnet_exists` |
| A mesh's range | exempt, as before |

- It is judged when a write puts a subnet in a place: creating a network, changing its subnet, site or virtual network, and choosing a virtual network's subnets from its side. The state the save leaves is judged, so two subnets can swap in one save.
- A save that moves nothing judges nothing: a duplicate recorded before the rule can still be renamed.
- Deleting a virtual network leaves its subnets at the site with none, as today, and is never refused, even when two of them are then the same.
- Two saves at once: the site is held first, then read.
- The import applies the same rule to the document. Older exports import as they did; a document with a repeated subnet is refused by an older IPMaze.
- Converting a workspace to Personal has no subnet to refuse any more: Personal has no rule of its own.

The migration only drops `uq_network_personal_subnet`. Going back needs the index again: it stops, and says so, while Personal holds a subnet twice.

## Whoever looked a network up by its subnet

- **Routes of a site-to-site VPN**: `network_id` is set only when exactly one network of the site has that subnet. With two, the route names neither and both are drawn as inside it, on the topology and on the site's page: which one a router reaches isn't recorded, so it isn't guessed.
- **A site's public addresses**: the same public range in two virtual networks of a site is one row, the network with addresses in use first, and its used count adds both.
- **Global search**: an address lists every site it may be at, one hit per site, with the network and its virtual network when the subnet is repeated there.

Already by id, unchanged: next free address, collisions, usage, a host's site, inventories, metrics, MazeDNS, export refs, the address map.

## Telling them apart

Where a subnet stands alone in a list, a menu or a drawing and the workspace has it more than once, its place follows it: the site, and the virtual network when it names one. A subnet that is there once looks as it does today. One helper decides it.
