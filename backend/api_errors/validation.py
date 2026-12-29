"""Error codes: validation area (#332). See api_errors/__init__.py.

What the pydantic validators and the `_normalize_*` / `assert_*` helpers in
`models.py` raise (`invalid(...)`), all 422."""

ERRORS: dict[str, tuple[int | None, str]] = {
    # ---- updates (#478) ----------------------------------------------------
    "field_not_nullable": (422, "{field} can't be null: leave it out to keep the current value"),
    # ---- shared normalizers (MAC, IP, CIDR) --------------------------------
    "mac_invalid": (422, "Invalid MAC address format."),
    "ipv4_invalid": (422, "Must be a valid IPv4 address"),
    "ipv4_address_invalid": (422, "Invalid IPv4 address"),
    "ip_address_invalid": (422, "Invalid IP address"),
    "ip_format_invalid": (422, "Invalid IP format."),
    "cidr_invalid": (422, "Must be a valid IPv4 CIDR"),
    "ip_outside_subnet": (422, "IP {ip} is not within subnet {subnet}"),
    # ---- images, emoji, email, language ------------------------------------
    "image_data_url_invalid": (422, "Invalid data URL"),
    "image_too_large": (422, "{label} payload exceeds {max_chars} characters"),
    "image_base64_invalid": (422, "{label} must be valid base64"),
    "image_type_unsupported": (422, "{label} must be a PNG, JPEG or WebP image"),
    "emoji_invalid": (422, "Must be a single emoji"),
    "emoji_too_long": (422, "Emoji must be at most {max_chars} characters"),
    "email_not_string": (422, "Email must be a string"),
    "email_too_long": (422, "Email exceeds {max_chars} characters"),
    "email_not_ascii": (422, "Email must be plain ASCII: write an international domain in its xn-- form"),
    "language_invalid": (422, "language must be one of {allowed} or null"),
    # ---- tenants and tokens ------------------------------------------------
    "tenant_role_invalid": (422, "role must be one of {allowed}"),
    "token_role_invalid": (422, "role must be one of {allowed}"),
    "api_token_scope_invalid": (422, "scope must be one of {allowed}"),
    # ---- sites -------------------------------------------------------------
    "site_color_invalid": (422, "color must be one of {allowed}"),
    "latitude_out_of_range": (422, "Latitude must be between -90 and 90"),
    "longitude_out_of_range": (422, "Longitude must be between -180 and 180"),
    "site_position_incomplete": (422, "latitude and longitude must both be set or both be null"),
    "last_seen_out_of_range": (422, "last_seen must be a date and time that exists in UTC"),
    "bandwidth_negative": (422, "Bandwidth must be non-negative"),
    "public_subnet_invalid": (422, "Must be a valid IPv4 CIDR (e.g. 198.51.100.0/29 or 203.0.113.42/32)"),
    "speedtest_expected_invalid": (422, "speedtest_expected must be true or false"),
    "site_cloud_invalid": (422, "cloud must be true or false"),
    # ---- Wi-Fi -------------------------------------------------------------
    "wifi_security_required": (422, "Security is required when a password is set: pick one of {allowed}"),
    "wifi_password_enterprise": (
        422,
        "An Enterprise network has no shared password: every user signs in with their own credentials",
    ),
    "ssid_too_long": (422, "SSID must be at most 32 bytes in UTF-8"),
    "wifi_band_invalid": (422, "Each band must be one of {allowed}"),
    "wifi_security_invalid": (422, "Security must be one of {allowed}"),
    # ---- networks ----------------------------------------------------------
    "dhcp_dns_invalid": (422, "Invalid IP in dhcp_dns: {value}"),
    "vlan_out_of_range": (422, "VLAN must be between 1 and 4094"),
    "dhcp_range_incomplete": (422, "dhcp_start and dhcp_end must both be set or both be null"),
    "dhcp_range_reversed": (422, "dhcp_start must be <= dhcp_end"),
    "dhcp_range_outside_subnet": (422, "DHCP range must be within the subnet"),
    "gateway_outside_subnet": (422, "Gateway must be within the subnet"),
    # ---- interfaces, hosts, reservations -----------------------------------
    "interface_addressing_invalid": (422, "addressing must be one of {allowed}"),
    "ip_requires_network": (422, "An IP requires a network"),
    "host_kind_invalid": (422, "kind must be one of {allowed}"),
    "host_role_invalid": (422, "role must be one of {allowed} or null"),
    # The SSH options never repeat what was typed, apart from an option's name:
    # a private key pasted there by mistake must not come back (#618).
    "ssh_option_malformed": (422, "Line {line}: write one option and its value, like \"Port 22\""),
    "ssh_option_not_allowed": (422, "Line {line}: {option} is not allowed here, only {allowed}"),
    "ssh_option_value_invalid": (422, "Line {line}: {option} has a value that is not allowed"),
    "ssh_option_repeated": (422, "Line {line}: {option} is there too many times"),
    "ssh_options_too_long": (422, "The SSH options must be at most {max} characters"),
    "reservation_note_required": (422, "A reservation needs a note"),
    # ---- site VPNs ---------------------------------------------------------
    "vpn_endpoint_empty": (422, "Endpoint must not be empty"),
    "vpn_endpoint_invalid": (422, "Endpoint must be a valid IP address or hostname"),
    "vpn_same_site": (422, "A VPN must connect two different sites"),
    # ---- overlays ----------------------------------------------------------
    "overlay_topology_invalid": (422, "topology must be one of {allowed}"),
    "overlay_member_kind_invalid": (422, "kind must be one of {allowed}"),
    "route_metric_out_of_range": (422, "metric must be between 1 and 9999"),
    # ---- appliances: panel layout, ports, links ----------------------------
    "panel_block_reversed": (422, "A block's first port must not be after its last"),
    "panel_order_invalid": (422, "order must be one of {allowed}"),
    "panel_align_invalid": (422, "align must be one of {allowed}"),
    "panel_align_multi_row": (422, "align only applies to a one-row block"),
    "panel_layout_empty": (422, "A front panel has at least one port"),
    "panel_blocks_overlap": (422, "Two blocks cover the same port"),
    "panel_hole_outside_block": (422, "Hole {number} is outside its block {first}–{last}"),
    "panel_block_all_holes": (422, "Block {first}–{last} is only holes: remove the block instead"),
    "panel_port_moved_twice": (422, "A port is given two numbers"),
    "panel_printed_place_twice": (422, "Place {number} is listed twice in printed_numbers"),
    "appliance_kind_invalid": (422, "kind must be one of {allowed}"),
    "appliance_cloud_field": (422, "An appliance of kind {kind} has no {field}"),
    "way_out_both": (422, "A subnet goes out through something or has no way out, not both"),
    "appliance_virtual_ap": (422, "An access point can't be virtual"),
    "appliance_not_virtual": (422, "Only a virtual appliance has nodes, bridges and MAC addresses on its ports"),
    "integrated_ap_router_only": (422, "Only a router can have an integrated access point"),
    "integrated_ap_virtual": (422, "A virtual router has no integrated access point"),
    "appliance_unmanaged_mgmt": (
        422,
        "An unmanaged appliance has no management address: clear its management IP, MAC and network, or mark it managed",
    ),
    "appliance_unmanaged_addresses": (
        422, "An unmanaged appliance has no addresses: remove them, or mark it managed",
    ),
    "port_speed_invalid": (422, "speed must be one of {allowed}"),
    "port_media_invalid": (422, "media must be one of {allowed}"),
    "port_role_invalid": (422, "role must be one of {allowed}"),
    "port_speed_media_mismatch": (422, "A {media} port can't run at {speed} (it takes {speeds})"),
    "port_poe_copper_only": (422, "PoE is copper only: a {media} port can't have it"),
    "port_poe_standard_invalid": (422, "poe_standard must be one of {allowed}"),
    "port_poe_standard_off": (422, "A port with a PoE standard supplies PoE: poe can't be false"),
    "poe_needed_invalid": (422, "poe_needed must be one of {allowed}"),
    "wireless_uplink_ap_only": (422, "Only an access point has a wireless uplink, and only to another access point or to a router with an integrated one"),
    "poe_needed_ap_only": (
        422,
        "Only an access point records the PoE it needs on itself: on a switch or a router it goes on the port that takes it",
    ),
    "port_poe_needed_ap": (422, "An access point records the PoE it needs on itself, not on a port"),
    "port_poe_both_ways": (422, "A port supplies PoE or takes it, never both"),
    "port_cellular_wan_only": (422, "A {media} port is a cellular modem: its role is wan"),
    "uplink_kind_invalid": (422, "kind must be one of {allowed}"),
    "uplink_role_invalid": (422, "role must be one of {allowed}"),
    "uplink_address_invalid": (422, "public_address must be an IP address or a subnet"),
    "port_range_reversed": (422, "A range's first port must not be after its last"),
    "port_ranges_overlap": (422, "Two default ranges cover the same port"),
    "link_peer_required": (422, "Exactly one of peer_port_id or peer_interface_id must be set"),
    "port_self_link": (422, "A port cannot be linked to itself"),
    "interface_self_link": (422, "An interface cannot be linked to itself"),
    "interface_self_bridge": (422, "An interface cannot attach to itself"),
    # ---- bonds -------------------------------------------------------------
    "bond_mode_invalid": (422, "mode must be one of {allowed}"),
    "bond_parent_required": (422, "Exactly one of appliance_id or host_id must be set"),
    # ---- audit -------------------------------------------------------------
    "audit_category_invalid": (422, "category must be one of {allowed}"),
}
