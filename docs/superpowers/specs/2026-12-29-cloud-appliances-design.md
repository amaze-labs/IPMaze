# Cloud components: what the provider runs at a cloud site

Issue: #717. Refs #528, #584, #598, #610, #688.

## Why

A site can be marked as cloud, but what stands there can only be recorded as a router, a switch or an access point. None of them exists in a cloud: there is a virtual network, an Internet gateway, a NAT gateway, a VPN gateway, a load balancer. So a cloud site looks incomplete, nothing says how a subnet reaches the Internet, and Cabling draws an almost empty box.

## Approaches

1. **New kinds of appliance** (chosen). They get the site, the addresses, the labels, the documentation links, the external ownership tag, the export and the token limits that an appliance already has. The cost: the code that takes "not an access point, not a switch" for "a router" must be found and corrected.
2. A table of its own, `cloud_component`. Cleaner names, but it repeats all of the above and adds one more thing to search, export, limit and link.
3. Only a label on virtual routers. Cheap, and it can't say which subnet goes out where.

## 1. The components

`NetworkAppliance.kind` gets five values, `CLOUD_APPLIANCE_KINDS`:

| Kind | What | Has |
|---|---|---|
| `vnet` | virtual network (VPC, VCN, VNet) | its subnets; `ranges`, optional: IPv4 subnets |
| `igw` | Internet gateway | nothing |
| `natgw` | NAT gateway | public addresses, private addresses |
| `vpngw` | VPN gateway | public addresses, private addresses |
| `lb` | load balancer | public addresses, private addresses |

- Provider-agnostic, like the overlays: no provider's name in the code, no provider's API. The `model` field is free text.
- Only at a site with `cloud` on (422 `cloud_site_required`). The switch can't be turned off while one is there or a subnet has a way out (409 `site_cloud_in_use`).
- Always virtual: the server sets `virtual`, whatever the caller sends. No port, cable, bond, PoE, placement, Wi-Fi or management address (422 / 409, one code each).
- The kind of a cloud component never changes, and a box never becomes one (409 `appliance_kind_cloud`).
- `cloud_network_id`, optional, on the other four: the `vnet` they belong to, at the same site. SET NULL when it is deleted.
- Routers and switches at a cloud site stay valid. A firewall on a machine of ours is still a virtual router (#584).

## 2. Subnets

- A subnet names its `vnet` by id: `Network.cloud_network_id`, SET NULL, chosen by the user and never read off the addresses. Null is "not recorded". The `vnet` edits the same data from its side, `subnet_ids`, as a set.
- `ranges` are optional. When present, a subnet outside them is refused (422 `cloud_subnet_outside`); when absent, nothing is checked. Two virtual networks of one site may have the same ranges.
- The first version derived the `vnet` from the range that contains the subnet, which made two virtual networks with the same private range impossible. Section 10 has the study of the change.
- The virtual network routes its subnets and holds their gateway address. `routerOf` answers with it when no recorded appliance or VIP has that address.
- **Way out**: `Network.way_out_id` (an `igw`, a `natgw` or a router of the same site; SET NULL) and `Network.no_way_out`. Three states: through something, none, not recorded. Both set is a 422. Public or private is derived from the kind: `igw` is public, the others are private.
- A way out in another virtual network is a 422. The form of a gateway edits the same data from its side, "Subnets that go out through it", in one save.

## 3. Addresses

- `PublicAddress.appliance_id`: a fourth possible holder, only for `natgw`, `vpngw` and `lb`. Still at most one holder. `public_addresses` on the appliance replaces the set, omitted or null keeps it; taken off, an address stays at the site, on nobody.
- Private addresses are the existing `ApplianceAddress` rows, with their collision rules.

## 4. Links to other sites

Two different things, and both must be right:

- **The provider's VPN gateway**: when an endpoint of a site-to-site VPN is one of its public addresses, the page and the drawing say "Tunnel to <site>". Matched at read time.
- **A mesh or VPN on a machine of ours**, for example a routing peer on a VM: it is already an overlay member with its routes, and stays so. No component is created for it and no gateway is asked for. The machine is drawn as the end of the link, with the ranges it routes, and the site page keeps its "Links to other sites" section.

A site can have either, both or none.

## 5. Interface

- **Site page** of a cloud site: Cloud network (the components, Add component), Subnets with their way out, Public addresses, Links to other sites, Machines.
- **Form**: type tiles; only the fields the type has. At a cloud site it offers the five types and Virtual router; elsewhere it is unchanged.
- **Choosing a subnet** is one searchable field (address, description, VLAN) with only the subnets of that site, and "Create subnet" under it: the network form opens on that site and the new subnet is selected on save. `vnet`: its subnets. `igw`, `natgw`: the subnets that go out through it. `vpngw`, `lb`: the subnet its address is in.
- **Everywhere else** a network is chosen (host, interface, bond, VIP, Wi-Fi, the addresses of a router or a switch) the list names the site and the virtual network next to the subnet, and a network can be created from there.
- **Logical**: the Internet and the other sites on top, the gateways on the edge of the virtual network, the subnets inside it, coloured by way out, the machines with their public address.
- **Cabling**: a cloud site alone shows "A cloud site has no cables to draw" and opens Logical. With all sites, only those with hardware are drawn.
- Path goes machine, subnet, way out, Internet. Sheet lists the components.

## 6. Where a cloud site is

- `Site.region` and `Site.zone`: free text, both optional, neither needing the other. Providers don't share one scheme, so nothing checks them against a list. A site that spans several zones leaves the zone empty.
- The API takes them on any site; only a cloud site shows them. Turning `cloud` off keeps what was written, like the line's speeds the other way round.
- `latitude` and `longitude` stay as they are: optional, both or neither, and always the exact point.
- **Estimate**: a cloud site with no coordinates and a region we know is placed at that region's city. Computed when shown, never stored and never sent by the API as a position: a stored guess would pass for a real one. Coordinates always win. The zone doesn't change it.
- What we know is a list in the SPA: region code, city, the city's coordinates. No call to an outside service, no provider named. A city's own name works too, upper or lower case.
- A code that two providers use for two cities is not guessed. The form asks which one, and the answer goes into the text: `eu-west-1 (Dublin)`. So the text says it all and nothing else is stored.
- A region that isn't in the list gives no position, and the form says so.
- Wherever the estimate is shown it says "Estimated from the region": the marker differs from an exact one, the map is zoomed out to the city, and no coordinates are printed or offered to copy.

## 7. The site form

- It starts with one choice, **On-premises** or **Cloud**, in place of the "Cloud provider" switch. A new site starts as On-premises.
- Under it, what only that kind of site has. On-premises: hardware with a front panel, cables and PoE, Wi-Fi, subscribed line speed. Cloud: virtual network, gateways, load balancers, region and zone.
- On-premises asks for the coordinates and the line's speeds, as today. Cloud asks for region and zone, then shows where the site is on the map with "Set exact point", which opens the coordinates (already open when they are set). It doesn't ask for the speeds: recorded ones are kept.
- A change to On-premises that the server refuses (`site_cloud_in_use`) says what to remove first.
- Render: canvas "5 · New site", four frames.

## 8. Internet speed at a cloud site

The speedtest agent works there as it is, but it measures the machine it runs on, with the limits of its size and of its way out, not a line of the site. Only the app changes: no new field, no change to the agent or the API.

- The page and the site card say "Measured from a machine here" and compare with no subscribed speed. One recorded earlier is kept, and shown as today when there is no speedtest.
- **Where it went out** is derived when shown, from the public IP that came with the measurement: "from vps-01" when a machine has that address, "through nat-main" when a gateway has it (any machine may be behind it), nothing when nobody recorded has it.
- `PUT /api/sites/{id}/public-ip` writes the same reported IP without a speedtest. So a name is shown only when the IP was reported together with the latest measurement, never next to an older one, and never on the 30-day history.
- One agent for each cloud site is the advice of the guide. Several end in one history and the last one shows, as at any site.

## 9. Compatibility

- Two additive migrations. The first changes no existing row; an existing cloud site shows "Way out not recorded" and works as before. The second adds `network.cloud_network_id` and fills it once, from the ranges, for a database that already recorded virtual networks with the first one.
- API: only new values and optional fields. A client that doesn't know them sends and reads what it did before.
- Export / import: `region`, `zone` on a site; `ranges`, `cloud_network_ref`, `way_out_ref`, `no_way_out`, `appliance_ref` on a public address; `cloud_network_ref` on a network too. Documents without them import as they do now. The import doesn't work the virtual network out from the ranges: no release ever exported one without the reference, and guessing it would keep the removed rule alive.
- Token limits (#688): the new fields get a place in the catalog, closed by default for a limited token until it is given.

## 10. The virtual network by id: what it touches

Why: private ranges repeat. A link that is an address breaks as soon as two virtual networks use the same one; an id doesn't.

| Where | Effect |
|---|---|
| On-prem sites | None on the data. Interfaces, VIPs, bonds, Wi-Fis and appliance addresses already name their network by id |
| Uniqueness of a subnet, next free IP, usage, address conflicts | Unchanged: they work on one network, by id |
| Logical drawing, site and appliance overviews | Read the stored link in place of the ranges |
| Export / import, token limits and writes | One more field, closed for a limited token until it is given |
| Integrations (`integrations/`) | None: none of them looks a subnet up by its address |
| Pickers of the whole app | Same mechanism everywhere (section 5) |

What each write does:

- The `vnet` is deleted: its subnets stay, with none recorded.
- The `vnet` or a subnet moves to another site while linked: refused, unless the same save clears the link. A site can't stop being a cloud one either.
- `ranges` change so that a chosen subnet is outside: refused, naming the subnet.
- A way out in another virtual network: refused, as before.

The same subnet recorded twice is still refused by the uniqueness rule of the networks, which this doesn't touch. Allowing it across sites and virtual networks is a change of its own.

## Not done

A speedtest for each machine, a zone for each subnet, provider sync, security groups and network ACLs, route tables, peering between virtual networks, IPv6 ranges, the addresses a provider keeps for itself in every subnet.
