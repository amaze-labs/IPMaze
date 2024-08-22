export interface Network {
  id: number;
  subnet: string;
  vlan_id: number; // Database key
  wifi_id: number; // Database key
  site_id: number; // Database key
  description: string;
  dhcp_range: string;
  gateway: string;
}
