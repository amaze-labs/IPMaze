"""Public addresses (#610): the records, and the lists on a line, an
interface and a VIP."""

ERRORS: dict[str, tuple[int, str]] = {
    "public_address_not_found": (404, "Public address not found."),
    "public_address_invalid": (422, "Not an IP address or a subnet, like 203.0.113.8 or 198.51.100.24/30."),
    "public_address_host_bits": (
        422, "{address} is an IP inside a subnet: write the subnet {subnet} or the IP {ip}."
    ),
    "public_address_place_required": (422, "A public address comes in at a site or on one of its lines: set one of the two."),
    "public_address_one_holder": (422, "A public address is on one machine at most: an interface, a VIP, a port or an appliance."),
    "public_address_on_bond_member": (
        422, "This interface is a member of a bond: set the public address on the bond's own interface."
    ),
    "public_address_no_site": (
        422, "There is no site to record this public address at: put the interface on a network of a site first."
    ),
    "public_address_at_site": (409, "{address} is already recorded at {site}."),
    "public_address_on_line": (409, "{address} is already on the line {line}."),
    "public_address_on_interface": (409, "{address} is already on {host}, interface {interface}."),
    "public_address_on_port": (409, "{address} is already on {appliance}, {port}."),
    "public_address_on_appliance": (409, "{address} is already on {appliance}."),
    "public_address_on_vip": (409, "{address} is already on the VIP {vip}."),
    "public_address_use_list": (
        409, "There is more than one public address here, or a machine has it: `{field}` can't say which one to change. Use the list of public addresses."
    ),
    "ip_used_by_public_address": (409, "{ip} is already recorded as a public address of this site."),
}
