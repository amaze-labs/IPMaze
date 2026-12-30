"""Error codes: network scans (#595). See api_errors/__init__.py."""

ERRORS: dict[str, tuple[int | None, str]] = {
    # ---- routers/scans.py --------------------------------------------------
    "scan_network_not_found": (404, "This site has no network {subnet}"),
    "scan_network_ambiguous": (409, "This site has the network {subnet} more than once: a scan can't tell which one it is of"),
    "scan_not_found": (404, "This network has no scan, or only one that is too old"),
    "scan_already_ignored": (409, "{device} is already ignored on this network"),
    "scan_ignore_not_found": (404, "This device is not among the ignored ones of this network"),
    # ---- models.py, ScanIgnoreCreate ---------------------------------------
    "scan_ignore_one": (422, "A device is ignored by its MAC address or by its IP address: exactly one of the two"),
    # ---- models.py, ScanReport ---------------------------------------------
    "scan_subnet_size": (422, "{subnet} can't be scanned: a scan is of a /20 to a /30"),
    "scan_address_outside": (422, "{ip} is not in {subnet}"),
    "scan_address_excluded": (422, "{ip} is one of the excluded addresses"),
    "scan_address_twice": (422, "{ip} is in the answers more than once"),
    "scan_mac_by_ping": (422, "{ip} has a MAC address, and a scan by ping sees none"),
    "scan_mac_missing": (422, "{ip} has no MAC address, and a scan by ARP always sees one"),
    "scan_port_by_arp": (422, "{ip} has a port, and a scan by ARP tries none"),
}
