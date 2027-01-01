"""Error codes: transfer area (#332). See api_errors/__init__.py.

The importer names the offending row first (`label`: "Host 'web-1'",
"Interface #3 (eth0)", ...), then the rule it breaks: the rule is the code,
the row is a param — sent in parts too, as `row` (`_row` in
routers/transfer.py, #334), so the SPA can say it in the user's language.
A dangling `_ref` is one code per kind of target, with `field` (the JSON
key) and `ref` as params."""

ERRORS: dict[str, tuple[int | None, str]] = {
    # ---- routers/transfer.py: scope and document ---------------------------
    "transfer_admin_only": (403, "Only tenant admins can export/import the tenant dataset"),
    "import_schema_unsupported": (422, "Unsupported $schema '{schema}', expected '{expected}'"),
    "import_workspace_not_empty": (409, "Workspace not empty. Pass replace=true to overwrite existing data."),
    # ---- limits, before anything is written (main.py, rate_limit.py too) ---
    "import_not_json": (415, "Send the document as JSON, with the header Content-Type: application/json."),
    "import_busy": (429, "Another import is running, or still arriving. Try again in a moment."),
    "import_upload_timeout": (408, "The document did not arrive within {seconds} seconds. Try again on a faster connection."),
    "import_too_many_rows": (413, "The document has {count} rows, the limit is {limit}. The server's administrator can raise it (MAX_IMPORT_ROWS)."),
    "import_too_many_values": (413, "The document has {count} keys, values and lists, the limit is {limit}. The server's administrator can raise it (MAX_IMPORT_ROWS)."),
    # A row the CRUD schema or a shared validator refuses; `message` is its text.
    "import_row_invalid": (422, "{label}: {message}"),
    "import_ref_duplicate": (422, "Duplicate {kind} _ref '{ref}' in payload"),
    # ---- routers/transfer.py: dangling references --------------------------
    "import_appliance_ref_not_found": (422, "{label}: {field} '{ref}' does not match any appliance"),
    "import_cluster_ref_not_found": (422, "{label}: {field} '{ref}' does not match any cluster"),
    "import_host_ref_not_found": (422, "{label}: {field} '{ref}' does not match any host"),
    "import_interface_ref_not_found": (422, "{label}: {field} '{ref}' does not match any interface"),
    "import_label_ref_not_found": (422, "{label}: {field} '{ref}' does not match any label"),
    "import_network_ref_not_found": (422, "{label}: {field} '{ref}' does not match any network"),
    "import_overlay_ref_not_found": (422, "{label}: {field} '{ref}' does not match any overlay"),
    "import_overlay_member_ref_not_found": (422, "{label}: {field} '{ref}' does not match any overlay member"),
    # The API's route_member_not_in_overlay, for a document (#460).
    "import_route_member_other_overlay": (422, "{label}: router member '{ref}' belongs to another overlay"),
    "import_port_ref_not_found": (422, "{label}: {field} '{ref}' does not match any port"),
    "import_uplink_ref_not_found": (422, "{label}: {field} '{ref}' does not match any uplink"),
    "import_in_line_device_ref_not_found": (422, "{label}: {field} '{ref}' does not match any in-line device"),
    "import_vip_ref_not_found": (422, "{label}: {field} '{ref}' does not match any VIP"),
    "import_site_ref_not_found": (422, "{label}: {field} '{ref}' does not match any site"),
    "import_wifi_ref_not_found": (422, "{label}: {field} '{ref}' does not match any wifi"),
    # The interface's Wi-Fi connection (#204) says "Wi-Fi", the network's and AP's "wifi".
    "import_connection_wifi_ref_not_found": (422, "{label}: wifi_ref '{ref}' does not match any Wi-Fi"),
    # ---- routers/transfer.py: hosts and HA placement -----------------------
    "import_primary_parent_not_eligible": (422, "{label}: the primary parent must be one of the eligible nodes"),
    "import_parent_is_self": (422, "{label}: a parent node cannot be self"),
    "import_parent_not_physical": (422, "{label}: parent host must be physical"),
    # ---- routers/transfer.py: interfaces -----------------------------------
    "import_ip_requires_network": (422, "{label}: an IP requires a network"),
    "import_dhcp_requires_network": (422, "{label}: a DHCP interface must be on a network"),
    "import_dhcp_with_ip": (422, "{label}: a DHCP interface cannot carry a static IP"),
    "import_reserved_requires_network": (422, "{label}: a DHCP reservation must be on a network"),
    "import_reserved_requires_ip": (422, "{label}: a DHCP reservation needs its IP"),
    "import_no_addressing_with_ip": (422, "{label}: an interface with no addressing cannot carry an IP"),
    "import_bridged_to_self": (422, "{label}: an interface cannot be bridged to itself"),
    "import_bridged_to_other_host": (422, "{label}: bridged_to interface must be on the same host"),
    "import_bridge_chain_cycle": (422, "{label}: bridge chain would form a cycle"),
    "import_bridge_chain_too_long": (422, "{label}: bridge chain exceeds 32 hops"),
    "import_duplicate_ip_interface": (422, "Duplicate IP '{ip}' in network '{network_ref}' (interface)"),
    "import_duplicate_subnet": (422, "{label}: subnet {subnet} is in the document twice, in the same place"),
    "import_duplicate_ip_vip": (422, "Duplicate IP '{ip}' in network '{network_ref}' (vip vs interface or other vip)"),
    "import_duplicate_ip_management": (
        422,
        "Duplicate IP '{ip}' in network '{network_ref}' (an appliance's address)",
    ),
    # ---- routers/transfer.py: site VPNs ------------------------------------
    "import_vpn_same_site": (422, "{label}: site_a and site_b must differ"),
    # ---- routers/transfer.py: appliances, ports, links ---------------------
    "import_wifi_on_non_ap": (422, "{label}: only an access point, or a router with an integrated one, can broadcast Wi-Fi"),
    "import_port_role_invalid": (422, "{label}: invalid role '{role}'"),
    "import_port_printed_number_duplicate": (422, "{label}: another port of its appliance is already number {printed_number}"),
    "import_wan_on_non_router": (422, "{label}: only routers can have WAN ports"),
    "import_link_peer_ambiguous": (422, "{label}: exactly one of peer_port_ref or peer_interface_ref must be set"),
    "import_port_linked_to_self": (422, "{label}: a port cannot be linked to itself"),
    "import_interface_linked_to_self": (422, "{label}: an interface cannot be linked to itself"),
    # ---- routers/transfer.py: VM interface -> bridge (#75) -----------------
    "import_bridge_attach_self": (422, "{label}: an interface cannot attach to itself"),
    # ---- routers/transfer.py: bonds ----------------------------------------
    "import_bond_mode_invalid": (422, "Bond '{name}': mode must be one of {modes}"),
    "import_bond_name_length": (422, "Bond '{name}': name must be 1-{max_length} characters"),
    "import_bond_parent_ambiguous": (422, "{label}: exactly one of appliance_ref or host_ref must be set"),
    "import_bond_member_not_port": (422, "{label}: member '{ref}' is not a port"),
    "import_bond_member_other_appliance": (422, "{label}: member '{ref}' belongs to a different appliance"),
    "import_bond_member_not_interface": (422, "{label}: member '{ref}' is not an interface"),
    "import_bond_member_other_host": (422, "{label}: member '{ref}' belongs to a different host"),
    "import_bond_device_on_appliance": (422, "{label}: only host bonds have a device interface"),
    "import_bond_device_not_interface": (422, "{label}: interface_ref '{ref}' is not an interface"),
    "import_bond_device_other_host": (422, "{label}: device interface '{ref}' belongs to a different host"),
    "import_bond_device_is_member": (422, "{label}: device interface '{ref}' can't also be a member"),
    "import_bond_device_shared": (422, "An interface can be the device of at most one bond"),
    "import_bond_device_in_bond": (422, "Interface '{ref}' is a bond's device and can't be a member of a bond"),
    # ---- routers/transfer.py: Wi-Fi connections (#204) ---------------------
    "import_ap_without_wifi": (422, "{label}: an access point needs a Wi-Fi"),
    "import_wifi_network_mismatch": (422, "{label}: its network must be one of the Wi-Fi's networks"),
    "import_wifi_on_bond": (422, "{label}: a bond and its members are cabled, not on a Wi-Fi"),
    "import_wifi_on_cabled": (422, "{label}: a cabled interface is not on a Wi-Fi"),
    "import_wifi_ap_not_ap": (422, "{label}: wifi_ap_ref '{ref}' is not an access point, nor a router with an integrated one"),
    "import_wifi_ap_not_broadcasting": (422, "{label}: that access point does not broadcast this Wi-Fi"),
    "import_wifi_ap_other_site": (422, "{label}: that access point is on another site than its network"),
    "import_uplink_port_not_wan": (422, "{label}: port_ref '{ref}' is not a WAN port"),
    "import_uplink_port_twice": (422, "{label}: port_ref '{ref}' already has an uplink"),
    "import_uplink_place_ambiguous": (422, "{label}: exactly one of port_ref and interface_ref is required"),
    "import_uplink_on_bond_member": (422, "{label}: interface_ref '{ref}' is in a bond — the line goes on the bond's own interface"),
    "import_uplink_interface_twice": (422, "{label}: interface_ref '{ref}' already has an uplink"),
}
