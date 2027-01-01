"""In-line devices and the paths through them (#749)."""

ERRORS: dict[str, tuple[int, str]] = {
    "in_line_device_not_found": (404, "In-line device not found"),
    "in_line_name_required": (422, "An in-line device needs a name"),
    "in_line_kind_invalid": (422, "kind must be one of: {allowed}"),
    "in_line_positions_out_of_range": (422, "A position is between 1 and 144"),
    "in_line_poe_injector_only": (422, "Only a PoE injector supplies PoE"),
    "in_line_in_use": (409, "Something goes through {name}: its kind and its site can't change"),
    "in_line_position_used": (409, "Position {position} of {name} is in use: it can't have fewer"),
    # ---- a path ----
    "path_position_required": (422, "{name} has {positions} positions: say which one"),
    "path_position_missing": (422, "{name} has {positions} positions: there is no {position}"),
    "path_position_taken": (409, "Position {position} of {name} is taken"),
    "path_device_taken": (409, "Something else already goes through {name}"),
    "path_device_twice": (422, "{name} is on the path twice"),
    "path_line_only": (422, "{name} is a modem or an ONT: it goes on an Internet line"),
    "path_cable_only": (422, "{name} is a PoE injector: it goes on a cable"),
    "path_on_cellular": (422, "A cellular port is the modem: its line goes through nothing"),
    "interface_not_cabled": (404, "This interface has no cable"),
    "port_line_has_path": (409, "The port's Internet line goes through other devices: take them off first"),
}
