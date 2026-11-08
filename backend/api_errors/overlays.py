"""Error codes: overlays area (#332). See api_errors/__init__.py."""

ERRORS: dict[str, tuple[int | None, str]] = {
    # ---- routers/overlays.py ----------------------------------------------
    "overlay_name_taken": (409, "An overlay named '{name}' already exists"),
    "overlay_member_exists": (409, "That host is already a member of this overlay"),
    "overlay_route_exists": (409, "That member already advertises this subnet in this overlay"),
    "network_ref_not_found": (404, "Network {network_id} not found"),
    "member_ref_not_found": (404, "Member {member_id} not found"),
    "router_member_needs_host": (422, "A router member must reference a host"),
    "overlay_ip_on_owned_network": (
        422,
        "This overlay owns a network; put the address on the member's interface on that network, not on overlay_ip",
    ),
    "overlay_subnet_and_network": (422, "Give the overlay a subnet or a network_id, not both"),
    "overlay_network_not_mesh": (422, "network_id must be a mesh network that no other overlay owns"),
    "overlay_range_required": (409, "A mesh keeps its range; delete the mesh instead"),
    "overlay_ip_on_members": (
        409,
        "Members still carry overlay_ip; clear it before giving the overlay a range",
    ),
    "overlay_legacy_link": (
        409,
        "This overlay's range is a site network; it can't be changed here",
    ),
    "mesh_address_outside": (409, "{ip} on {host} would fall outside {subnet}"),
    "route_member_not_in_overlay": (422, "router_member_id must be a member of this overlay"),
    "route_member_not_router": (422, "router_member_id must reference a member with is_router set"),
    "route_network_subnet_mismatch": (
        422,
        "network_id must be a network whose subnet is exactly {subnet}; leave it null for a summary route",
    ),
    "route_network_wrong_site": (422, "network_id must be a network at the route's site"),
    # ---- routers/topology.py ----------------------------------------------
    "topology_scope_exclusive": (422, "site_id and network_id are mutually exclusive"),
    # ---- routers/inventory.py ---------------------------------------------
    # `!r` keeps today's quoting: Label 'web' not found.
    "inventory_label_not_found": (404, "Label '{label}' not found"),
}
