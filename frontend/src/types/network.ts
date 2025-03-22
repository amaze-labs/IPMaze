import { Vlan } from "./vlan";
import { Wifi } from "./wifi";

export type Network = {
    id: number;
    vlan: Vlan;
    wifi: Wifi;
    siteId: number;
    description?: string;
    cidr: string;
    gateway: string;
    dns: string[];
    dhcp: boolean;
    dhcpRange: string;
}    