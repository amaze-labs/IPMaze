"""Error codes: networks area (#332). See api_errors/__init__.py."""

ERRORS: dict[str, tuple[int | None, str]] = {
    # ---- models.py: a network's kind (#343) --------------------------------
    "network_kind_invalid": (422, "kind must be one of {allowed}"),
    "mesh_network_fields": (422, "A mesh network has no site, gateway, DHCP range, VLAN or Wi-Fi"),
    "site_network_needs_site": (422, "A site network needs a site"),
    # ---- routers/networks.py ----------------------------------------------
    "mesh_network_via_overlay": (422, "A mesh network is created by its overlay: set the overlay's subnet"),
    "mesh_network_locked": (422, "Only the description of a mesh network can be changed here; edit its overlay"),
    "mesh_network_delete_via_overlay": (409, "This network is a mesh's range; delete the mesh instead"),
    "not_on_mesh_network": (422, "A VIP, an appliance's address or a reservation can't use a mesh network"),
    "subnet_exists": (409, "{place} already has the subnet {subnet}"),
    "subnet_address_outside": (
        409,
        "{ip} is recorded in this network and would be outside {subnet} (addresses left outside: {count}). Move or remove it first",
    ),
    # One code per number: the sentence agrees with the count.
    "network_ap_pinned_interface": (
        409,
        "{count} interface is pinned to an access point of this network's site: move it first",
    ),
    "network_ap_pinned_interfaces": (
        409,
        "{count} interfaces are pinned to an access point of this network's site: move them first",
    ),
    "network_wifi_interface": (409, "{count} interface is on a Wi-Fi you are removing from this network: disconnect it first"),
    "network_wifi_interfaces": (409, "{count} interfaces are on a Wi-Fi you are removing from this network: disconnect them first"),
    "network_full": (409, "No free static address in this network"),
    # ---- routers/_ip_validation.py (interfaces, bonds, VIPs, appliances) --
    "ip_is_gateway": (
        422,
        "IP {ip} is the gateway of network {subnet}: only an appliance or a VIP can take it",
    ),
    "ip_is_network_address": (
        422,
        "IP {ip} is the network address of {subnet} and cannot be reassigned to a host or VIP",
    ),
    "ip_is_broadcast_address": (
        422,
        "IP {ip} is the broadcast address of {subnet} and cannot be reassigned to a host or VIP",
    ),
    "dhcp_requires_network": (422, "A DHCP interface must be on a network"),
    "dhcp_forbids_ip": (422, "A DHCP interface cannot carry a static IP — the address belongs to the DHCP server"),
    "reserved_requires_network": (422, "A DHCP reservation must be on a network"),
    "reserved_requires_ip": (422, "A DHCP reservation needs its IP — for an address that can change use dhcp"),
    "no_addressing_forbids_ip": (422, "An interface with no addressing cannot carry an IP"),
    # The sentence of `models.find_ip_collision_in_network`, passed through
    # until that helper names its own codes.
    "ip_used_by_interface": (409, "IP {ip} is already used by an interface in this network"),
    "ip_used_by_vip": (409, "IP {ip} is already used by a VIP in this network"),
    "ip_used_by_appliance": (409, "IP {ip} is already used by an appliance in this network"),
    "ip_used_by_overlay_member": (409, "IP {ip} is already used by a member of this mesh"),
    # ---- routers/reservations.py ------------------------------------------
    "ip_already_reserved": (409, "IP {ip} is already reserved on this network"),
    # ---- routers/vips.py --------------------------------------------------
    "vip_cluster_and_routers": (422, "A VIP is held by a cluster or by routers, not by both"),
    "vip_router_only": (422, "{name} isn't a router: only a router can hold a VIP"),
    "vip_router_no_address": (422, "{name} has no address on the VIP's network"),
    "vip_held_by_routers": (409, "The VIP {vip} is held by routers: take them off it first"),
}
