"""Error codes: appliances area (#332). See api_errors/__init__.py."""

ERRORS: dict[str, tuple[int | None, str]] = {
    # ---- routers/appliances.py --------------------------------------------
    # find_ip_collision_in_network's sentence (models.py), passed through as a 409.
    "port_not_found": (404, "Port not found"),
    "ap_uplink_intrinsic": (409, "An access point's uplink is intrinsic — it goes away with the AP"),
    "wan_port_router_only": (422, "Only routers can have WAN ports"),
    "uplink_needs_wan": (422, "Only a WAN port is on an Internet uplink"),
    "uplink_not_found": (404, "There is no Internet uplink here"),
    "port_has_uplink": (409, "This port is on an Internet uplink: remove the uplink before it stops being a WAN port"),
    "wifi_ap_only": (422, "Only an access point, or a router with an integrated one, can broadcast Wi-Fi"),
    "wifi_ref_not_found": (404, "Wifi {wifi_id} not found"),
    # The template is the plural; for count == 1 the detail reads
    # "1 interface is pinned ... move it first".
    "ap_clients_pinned_off_site": (
        409,
        "{count} interfaces are pinned to this access point on a network of its site: move them first",
    ),
    "ap_clients_pinned_wifi": (
        409,
        "{count} interfaces are pinned to this access point on a Wi-Fi it would stop broadcasting: move them first",
    ),
    "integrated_ap_has_uplinks": (
        409,
        "{count} access points are uplinked to this router over the air: move them first",
    ),
    # ---- routers/_appliance_addresses.py (#624) ---------------------------
    "appliance_address_twice": (422, "IP {ip} is on this appliance twice in network {subnet}"),
    "appliance_gateway_needs_address": (422, "To record the gateway, give the appliance an IP and its network"),
    "network_gateway_recorded": (409, "Network {subnet} already has gateway {gateway}"),
    "port_zero_reserved": (422, "Port 0 is reserved for an access point's intrinsic uplink"),
    "port_number_taken": (409, "Port number {number} already exists on this appliance"),
    "port_printed_number_taken": (409, "Another port of this appliance is already number {printed_number}"),
    "port_prefix_without_number": (422, "A prefix goes before a printed number: this port has none"),
    "panel_printed_place_empty": (422, "No port ends up on place {number}"),
    "panel_port_numbers_collide": (422, "Two ports would end up on number {number}"),
    "panel_port_move_outside_layout": (422, "Port number {number} is in no block of the layout"),
    "panel_hole_port_connected": (409, "Port {number} is connected (a cable, a bond or an uplink): disconnect it before removing it"),
    "ap_uplink_fixed": (422, "An access point's uplink keeps port number 0 and role uplink"),
    "panel_too_many_ports": (422, "A front panel holds at most {max_ports} ports"),
    "wireless_uplink_not_found": (404, "The access point to uplink to was not found"),
    "wireless_uplink_to_self": (422, "An access point can't be uplinked to itself"),
    "wireless_uplink_loop": (409, "{name} already goes through this access point: the uplink would loop"),
    "uplink_cabled": (409, "This access point's uplink is cabled: disconnect the cable first"),
    "uplink_over_air": (409, "{name}'s uplink is wireless: disconnect it before cabling it"),
    "port_already_connected": (409, "This port is already connected"),
    "port_link_to_self": (422, "A port cannot be linked to itself"),
    "peer_port_not_found": (404, "Peer port not found"),
    "peer_port_already_connected": (409, "The peer port is already connected"),
    # ---- routers/_cloud.py (#717) -----------------------------------------
    "cloud_site_required": (422, "{site} is not a cloud site: cloud components, virtual networks and ways out are only at one"),
    "appliance_kind_cloud": (409, "{name} can't change between a cloud component and a device: add a new one"),
    "appliance_cloud_duplicate": (409, "A cloud component can't be duplicated: add a new one"),
    "appliance_cloud_port": (409, "{name} is a cloud component: it has no ports, cables or bonds"),
    "cloud_subnet_outside": (422, "{subnet} is not inside the ranges of {name}"),
    "cloud_network_not_found": (404, "Virtual network not found"),
    "cloud_network_invalid": (422, "{name} is not a virtual network of this site"),
    "way_out_not_found": (404, "Way out not found"),
    "way_out_invalid": (
        422, "{subnet} can't go out through {name}: it takes an Internet gateway, a NAT gateway or a router of its site",
    ),
    "way_out_other_network": (
        422, "{subnet} is in the virtual network {network} and {name} is in {other}: a subnet goes out through its own",
    ),
    "cloud_component_in_use": (
        409, "{name} can't leave its site: {user} still names it. Change that first",
    ),
    "appliance_holds_vip": (
        409, "{name} holds the VIP {vip} and would have no address on its network: take it off the VIP first",
    ),
    # ---- virtual appliances (#584) ----------------------------------------
    "appliance_virtual": (409, "{name} is virtual: it has no front panel, no PoE and no VLANs on its ports"),
    "appliance_cabled": (409, "{name} has a port with a cable or in a bond: disconnect it before making it virtual"),
    "port_virtual": (409, "A virtual appliance's port has no cable, bond, speed, media, PoE or VLANs, and is never disabled"),
    "port_number_required": (422, "Give the port its place on the front panel (number)"),
    "port_not_connected": (404, "This port is not connected"),
}
