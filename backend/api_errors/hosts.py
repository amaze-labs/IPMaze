"""Error codes: hosts area (#332). See api_errors/__init__.py."""

ERRORS: dict[str, tuple[int | None, str]] = {
    # ---- routers/hosts.py -------------------------------------------------
    "parent_requires_vm": (422, "Only VMs (kind=virtual) can be assigned to a parent host"),
    "host_own_parent": (422, "A host cannot be its own parent"),
    "parent_host_ref_not_found": (404, "Parent host {host_id} not found"),
    "parent_not_physical": (422, "Parent host must be a physical host"),
    "parent_chain_cycle": (400, "Parent host chain would form a cycle"),
    "parent_chain_too_deep": (400, "Parent host chain exceeds 32 hops"),
    "label_ref_not_found": (404, "Label {label_id} not found"),
    "placement_mixed_clusters": (422, "All placement nodes must belong to the same cluster"),
    "cluster_ref_not_found": (404, "Cluster {cluster_id} not found"),
    "primary_parent_not_eligible": (422, "The primary parent must be one of the eligible nodes"),
    "host_on_wifi": (409, "{hostname} has an interface on a Wi-Fi: disconnect it before making the host virtual"),
    "host_takes_poe": (409, "{hostname} has an interface that takes PoE: clear it before making the host virtual"),
    "host_has_port": (
        409, "{hostname} has an interface with a port type or a speed: clear them before making the host virtual"
    ),
    "host_runs_vms": (409, "VMs or virtual appliances run on {hostname}: move them to another node before making it virtual"),
    # ---- routers/interfaces.py --------------------------------------------
    "uplink_on_bond_member": (422, "This interface is in a bond: record the line on the bond's own interface"),
    "uplink_on_mesh_interface": (422, "An interface on a mesh network is not on an Internet line"),
    "bond_device_host_fixed": (422, "This interface is a bond's device and stays on the bond's host"),
    "bond_member_host_fixed": (422, "This interface is in a bond and stays on the bond's host: take it out of the bond first"),
    "interface_poe_not_physical": (422, "Only a physical host's network port takes PoE"),
    "interface_port_not_physical": (
        422, "Only a physical host's network port has a type and a speed; a bond's are on each of its members"
    ),
    "bridge_target_interface_not_found": (404, "The interface to sit on was not found"),
    "bridge_to_self": (422, "An interface can't sit on itself"),
    "bridge_other_host": (422, "An interface can only sit on another interface of the same host"),
    "bridge_chain_cycle": (422, "These interfaces would end up sitting on each other in a loop"),
    "bridge_chain_too_deep": (422, "More than 32 interfaces would sit on one another"),
    "interface_order_incomplete": (422, "interface_ids must list every interface of this host exactly once"),
    "bond_device_delete": (409, "This interface is a bond's device — remove the bond instead"),
    # ---- routers/host_links.py (the peer interface ones also in appliances.py)
    "peer_interface_not_found": (404, "Peer interface not found"),
    "interface_link_to_self": (422, "An interface cannot be linked to itself"),
    "interface_already_connected": (409, "This interface is already connected"),
    "peer_interface_already_connected": (409, "The peer interface is already connected"),
    "interface_not_linked": (404, "This interface is not connected to another host"),
    "bridge_interface_not_found": (404, "Bridge interface not found"),
    "attach_to_self": (422, "An interface cannot attach to itself"),
    "bridge_same_host": (422, "The bridge must be on a different (parent) host"),
    "attach_requires_vm": (422, "Only VM interfaces can attach to a bridge"),
    "bridge_not_on_parent": (422, "The bridge must be on one of the nodes it may run on"),
    "already_attached": (409, "This interface is already attached to that bridge"),
    "attachment_not_found": (404, "Attachment not found"),
    # ---- routers/bonds.py -------------------------------------------------
    "appliance_bond_no_network": (422, "Only host bonds carry a network / IP (appliance ports have none)"),
    "bond_member_not_appliance_port": (422, "Member {member_id} is not a port of this appliance"),
    "bond_member_not_host_interface": (422, "Member {member_id} is not an interface of this host"),
    "bond_member_out_of_scope": (422, "Member {member_id} is not in scope"),
    "bond_member_is_bond_device": (422, "Member {member_id} is a bond's own interface and can't be bonded"),
    "bond_member_on_wifi": (422, "Member {member_id} is on a Wi-Fi: a bond's members are cabled"),
    "bond_member_has_uplink": (409, "Member {member_id} is on an Internet line: remove the line first, then record it on the bond"),
    "bond_link_to_self": (422, "A bond can't connect to itself"),
    "bond_link_needs_appliance": (422, "A connection must involve an appliance"),
    # ---- routers/_iface_wifi.py -------------------------------------------
    "wifi_ap_needs_wifi": (422, "An access point needs a Wi-Fi"),
    "wifi_vm_interface": (422, "A VM's interface is bridged, not on a Wi-Fi"),
    "wifi_bond_interface": (422, "A bond and its members are cabled, not on a Wi-Fi"),
    "wifi_network_mismatch": (422, "The interface's network must be one of this Wi-Fi's networks"),
    "wifi_network_interface": (
        409,
        "{count} interface is on this Wi-Fi through a network you are removing from it: disconnect it first",
    ),
    "wifi_network_interfaces": (
        409,
        "{count} interfaces are on this Wi-Fi through a network you are removing from it: disconnect them first",
    ),
    "wifi_ap_not_ap": (422, "Only an access point, or a router with an integrated one, carries a Wi-Fi"),
    "wifi_ap_not_broadcasting": (422, "That access point does not broadcast this Wi-Fi"),
    "wifi_ap_other_site": (422, "That access point is on another site: it does not carry this network"),
    "wifi_interface_cabled": (409, "This interface is cabled: disconnect it before putting it on a Wi-Fi"),
    "wifi_interface_port": (
        409, "An interface on a Wi-Fi has no port type or speed: clear them, or disconnect the Wi-Fi, first"
    ),
    # ---- routers/clusters.py ----------------------------------------------
    "host_ref_not_found": (404, "Host {host_id} not found"),
    "vip_ref_not_found": (404, "VIP {vip_id} not found"),
}
