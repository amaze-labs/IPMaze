import { Dhcp } from "./dhcp";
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
    dhcp?: Dhcp;
}    