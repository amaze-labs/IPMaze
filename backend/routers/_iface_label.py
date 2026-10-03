"""What an interface is called where it is shown (#201). Its name when it has
one; otherwise what IS recorded about it — its network's VLAN (or subnet),
else the tail of its MAC — never an invented `eth0`. Every read model that
flattens an interface into a display string goes through here."""

from typing import Optional

from models import Interface, Network


def interface_label(i: Interface, network: Optional[Network]) -> str:
    """`eth0`; unnamed: `VLAN 20`, `10.20.0.0/24`, `NIC EE:01`, `NIC`."""
    if i.name:
        return i.name
    if network is not None:
        return f"VLAN {network.vlan}" if network.vlan is not None else network.subnet
    if i.mac:
        return f"NIC {i.mac[-5:]}"
    return "NIC"
