"""Error codes: overlays area (#332). See api_errors/__init__.py."""

ERRORS: dict[str, tuple[int | None, str]] = {
    # ---- routers/overlays.py ----------------------------------------------
    "overlay_name_taken": (409, "An overlay named '{name}' already exists"),
    "overlay_member_exists": (409, "That host or appliance is already a member of this overlay"),
    "overlay_route_exists": (409, "That member already advertises this subnet in this overlay"),
    "network_ref_not_found": (404, "Network {network_id} not found"),
    "member_ref_not_found": (404, "Member {member_id} not found"),
    "router_member_needs_host": (422, "A router member must reference a host or an appliance"),
    "member_host_and_appliance": (422, "A member is a host or an appliance, not both"),
    "appliance_ref_not_found": (404, "Appliance {appliance_id} not found"),
    "overlay_ip_on_owned_network": (
        422,
        "This overlay owns a network; put the address on the member's interface on that network, not on overlay_ip",
    ),
    "overlay_subnet_and_network": (422, "Give the overlay a subnet or a network_id, not both"),
    "overlay_network_not_mesh": (422, "network_id must be a mesh network that no other overlay owns"),
    "overlay_range_required": (409, "A mesh keeps its range; delete the mesh instead"),
    "overlay_ip_on_members": (
        409,
        "Members with a host still carry overlay_ip; clear it before giving the overlay a range",
    ),
    "overlay_legacy_link": (
        409,
        "This overlay's range is a site network; it can't be changed here",
    ),
    "mesh_address_outside": (409, "{ip} on {host} would not be a usable address of {subnet}"),
    "mesh_member_address_taken": (409, "{ip} is used twice in the new range"),
    "route_member_not_in_overlay": (422, "router_member_id must be a member of this overlay"),
    "route_member_not_router": (422, "router_member_id must reference a member with is_router set"),
    "member_has_routes": (409, "This member still advertises routes; remove them or give them to another router first"),
    "route_network_subnet_mismatch": (
        422,
        "network_id must be a network whose subnet is exactly {subnet}; leave it null for a summary route",
    ),
    "route_network_wrong_site": (422, "network_id must be a network at the route's site"),
    # ---- routers/overlay_sites.py (#343 M7, M8, M14) -----------------------
    "overlay_managed_by_integration": (
        409,
        "This overlay is kept by an integration; change it there",
    ),
    "overlay_has_no_range": (422, "Give the mesh a range first"),
    "mesh_router_wrong_site": (422, "{host} is not at this site"),
    "mesh_iface_not_on_mesh": (422, "That interface is not {host}'s interface on the mesh"),
    "mesh_router_interface_choice": (
        422,
        "Give each router an existing interface_id or a new interface, not both",
    ),
    "mesh_router_peer_choice": (
        422,
        "Give each router a host_id or an appliance_id, not both",
    ),
    "mesh_appliance_router_address": (
        422,
        "Give an appliance router its address on the mesh (ip), and no interface",
    ),
    "mesh_router_listed_twice": (422, "{host} is listed twice"),
    "mesh_entries_need_router": (422, "Pick at least one routing peer to expose entries"),
    "mesh_iface_exists": (
        422,
        "{host} already has an interface on this mesh; send its interface_id",
    ),
    # ---- routers/topology.py ----------------------------------------------
    "topology_scope_exclusive": (422, "site_id and network_id are mutually exclusive"),
    # ---- routers/inventory.py ---------------------------------------------
    # `!r` keeps today's quoting: Label 'web' not found.
    "inventory_label_not_found": (404, "Label '{label}' not found"),
}
