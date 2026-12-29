# Virtual appliances, Internet lines on any host, and the Internet section

Supersedes `2026-12-23-virtual-router-design.md` (a router as a host with the role `router`). Refs #584, #597, #598, #610, #624, #642.

## Why

A firewall that runs as a VM recorded as a Host made the Hosts list confusing: a network device among the servers. It is a network appliance like the others, and it happens to be virtual. The host role `router` goes away before it was ever released.

## 1. Virtual appliance

- `NetworkAppliance.virtual` (bool, default false), for a router or a switch. An access point can't be one: 422 `appliance_virtual_ap`.
- **Placement**, its own and with the VM's rules (#133): `parent_host_ids` (the nodes it may run on, table `appliance_parent`: `appliance_id`, `host_id`) and `parent_host_id` (the current one, optional; empty with a non-empty set = unknown, never guessed). Nodes are physical hosts of one cluster. On a physical appliance a non-empty placement is 422 `appliance_not_virtual`. Whatever already looks at a VM's placement looks at this one too: a node's cluster changes, a node becomes virtual, a node is deleted.
- **Ports are its virtual NICs**: name (label), role, `mac`, the bridges of its nodes they are attached to. `POST …/ports` on a virtual appliance needs no `number` (the next free place). `bridge_interface_ids` on a port create / update replaces the set, omitted or null keeps it; the rules are the ones of a VM's interface (table `appliance_port_bridge`: `port_id`, `bridge_interface_id`). A node that leaves the placement takes its bridges with it.
- **No front panel, no cable, no bond, no PoE**: a cable or a bond on one of its ports is 409 `port_virtual`, the panel save and the bulk PoE are 409 `appliance_virtual`. The import checks the same.
- **Changing it later**: physical to virtual is refused while a port has a cable or is in a bond (409 `appliance_cabled`); otherwise the same save clears what only a front panel has (the layout, speed, media, PoE). Virtual to physical drops the placement and the bridges, as for a VM. The form says it before saving.
- Everything else is an appliance's: site, addresses (#624), gateway, Internet line on a WAN port.
- **A pair behind a VIP** (CARP / VRRP). *Since #664 its routers are recorded on the VIP (`appliance_ids`), on any network, and nothing is derived; the rule below only filled in the VIPs there were then.* It is derived, never stored: a VIP whose IP is its network's gateway and that has no cluster stands in front of the router appliances (virtual or not) of that site with an address on that network. One rule in the backend, `pair` in the appliance overview, `shared_with` on a line. None is called active. Record the line once, on one of them.

## 2. Hosts

- The role `router` is removed from the closed set. The migration sets it to NULL where a preview build of this branch stored it; nothing else of those hosts changes. No interface may take a gateway address (a VIP and an appliance may).
- **An Internet line on any host's interface**, whatever its role: a server on its own line, a rented one. Never on a bond's member (its device row takes it) nor on a mesh interface. Off by default in the form: "Connected directly to the Internet".
- Removing a line takes `?keep_addresses=true` (ports and interfaces): its public addresses stay at the site, on no line and on nobody. Without it they go with the line, as before.
- **A host's site when no address says it**: with ZERO votes (never on a conflict) the one site of the nodes it may run on, else the one site of its cluster's other members, direct evidence only. One rule for every caller, in `routers/_host_site.py`.

## 3. Public addresses

- A port of an appliance can have one: `PublicAddress.port_id` (SET NULL), at most one of interface / VIP / port. Inside a registered network the appliance that has the address as its own may also have it as its public address, like an interface.
- `PUT …/ports/{port_id}/uplink` takes `make_wan` (default false): the port becomes WAN in the same transaction, with the rules of a port update. A public address in the list that the site already has on no line moves onto the line, with whoever has it, instead of a 409.

## 4. The site page's Internet section

By line, always in the same shape; with no line it says so, shows the address the agent sees and offers "Set up the line" (router, port, type, use, carrier, speed, the address filled in; one save) or "Record the address only" (a provider's cloud, a rented server).

## 5. An access point with only its uplink (#642)

An empty panel is valid for an access point (no port but its own uplink) and still refused for a router or a switch (422 `panel_layout_empty`).

## Not done

No automatic conversion of a VM into an appliance, no hypervisor sync, no active node of a pair, no power or cable on a virtual port.
