import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  NetworkAppliance,
  NetworkApplianceSchema,
  ApplianceCreate,
  ApplianceUpdate,
  AppliancePanelUpdate,
  AppliancePort,
  AppliancePortSchema,
  ApplianceLink,
  ApplianceLinkSchema,
  type ApplianceKind,
  ApplianceOverview,
  ApplianceOverviewSchema,
  PoeNeed,
  PoeStandard,
  PortMedia,
  PortRole,
  PortSpeed,
  PathStepInput,
  Uplink,
  UplinkSchema,
  UplinkInput,
} from "@/api/schemas";

// ---- Overview (read model) -------------------------------------------

// Under ["appliances"], so every existing appliance / port / link / wiring
// invalidation covers it.
export const APPLIANCES_OVERVIEW_KEY = ["appliances", "overview"] as const;
export const applianceOverviewKey = (id: string) => [...APPLIANCES_OVERVIEW_KEY, id] as const;

/** Aggregated rows for every appliance in scope (GET /api/appliances/overview). */
export async function listAppliancesOverview(): Promise<ApplianceOverview[]> {
  const data = await apiFetch<unknown>("/api/appliances/overview");
  return z.array(ApplianceOverviewSchema).parse(data);
}

/** What a site's drawings show: its appliances, the far ends of their cables,
 *  and who has an address on one of its networks. */
export async function listAppliancesOverviewAroundSite(siteId: string): Promise<ApplianceOverview[]> {
  const data = await apiFetch<unknown>(`/api/appliances/overview?around_site_id=${encodeURIComponent(siteId)}`);
  return z.array(ApplianceOverviewSchema).parse(data);
}

/** One appliance's aggregated row; a missing or foreign id is a 404 ApiError. */
export async function getApplianceOverview(id: string): Promise<ApplianceOverview> {
  const data = await apiFetch<unknown>(`/api/appliances/overview?appliance_id=${encodeURIComponent(id)}`);
  const [row] = z.array(ApplianceOverviewSchema).parse(data);
  return row;
}

// ---- Appliances ------------------------------------------------------

export async function listAppliances(): Promise<NetworkAppliance[]> {
  const data = await apiFetch<unknown>("/api/appliances");
  return z.array(NetworkApplianceSchema).parse(data);
}

/** The virtual networks: what names a cloud subnet's place. */
export async function listCloudNetworks(): Promise<NetworkAppliance[]> {
  const data = await apiFetch<unknown>(`/api/appliances?kind=vnet`);
  return z.array(NetworkApplianceSchema).parse(data);
}

export interface ApplianceFilter {
  kind?: readonly ApplianceKind[];
  site_id?: string;
  /** With an address on it. */
  network_id?: string;
  /** That broadcast it. */
  wifi_id?: string;
}

/** The few a form offers whole: a site's, a network's, a Wi-Fi's. */
export async function listAppliancesWhere({ kind = [], ...filter }: ApplianceFilter): Promise<NetworkAppliance[]> {
  const params = new URLSearchParams(Object.entries(filter).filter(([, id]) => id) as [string, string][]);
  for (const k of kind) params.append("kind", k);
  const data = await apiFetch<unknown>(`/api/appliances?${params}`);
  return z.array(NetworkApplianceSchema).parse(data);
}

export async function createAppliance(
  input: ApplianceCreate,
): Promise<NetworkAppliance> {
  const data = await apiFetch<unknown>("/api/appliances", {
    method: "POST",
    json: input,
  });
  return NetworkApplianceSchema.parse(data);
}

/** A new one like it: what is copied is the API's to say (#758). */
export async function duplicateAppliance(
  id: string,
  input: { name: string; site_id: string; copy_labels: boolean },
): Promise<NetworkAppliance> {
  const data = await apiFetch<unknown>(`/api/appliances/${id}/duplicate`, { method: "POST", json: input });
  return NetworkApplianceSchema.parse(data);
}

export async function updateAppliance(
  id: string,
  input: ApplianceUpdate,
): Promise<NetworkAppliance> {
  const data = await apiFetch<unknown>(`/api/appliances/${id}`, {
    method: "PUT",
    json: input,
  });
  return NetworkApplianceSchema.parse(data);
}

/** Save the front-panel layout and make the ports match it (#177): the one
 *  place the SPA adds and removes ports. */
export async function updateAppliancePanel(
  id: string,
  input: AppliancePanelUpdate,
): Promise<NetworkAppliance> {
  const data = await apiFetch<unknown>(`/api/appliances/${id}/panel`, {
    method: "PUT",
    json: input,
  });
  return NetworkApplianceSchema.parse(data);
}

export async function deleteAppliance(id: string): Promise<void> {
  await apiFetch(`/api/appliances/${id}`, { method: "DELETE" });
}

// ---- Ports (nested) --------------------------------------------------

export interface AppliancePortInput {
  /** The place on the front panel (#519). A virtual appliance's port can be
   *  created without it: the next free one. */
  number?: number;
  /** The number printed on the device; null = none. Omitted on create: the
   *  place, when no other port prints it. */
  printed_number?: number | null;
  /** What goes before it (#636); "" = nothing. */
  number_prefix?: string;
  label?: string | null;
  speed?: PortSpeed | null;
  media?: PortMedia | null;
  poe?: boolean;
  /** Null = not recorded (#583). */
  poe_standard?: PoeStandard | null;
  /** The PoE the appliance takes through it; null = none. Never on an access
   *  point's port (#634). */
  poe_needed?: PoeNeed | null;
  role?: PortRole;
  untagged_vlan?: number | null;
  tagged_vlans?: string | null;
  /** Turned off on the device (#707). */
  disabled?: boolean;
  /** A virtual appliance's port only. */
  mac?: string | null;
  /** Replaces the set of bridges; omitted keeps it. */
  bridge_interface_ids?: string[];
}

export type AppliancePortPatch = Partial<AppliancePortInput> & {
  /** Drop the port's Internet line in the same save (#567). */
  remove_uplink?: boolean;
  /** Give the VLANs sent to every port of the bond it is in (#632). */
  whole_bond?: boolean;
};

/** Add a port to a virtual appliance: its NICs have no front panel. */
export async function createAppliancePort(applianceId: string, input: AppliancePortInput): Promise<AppliancePort> {
  const data = await apiFetch<unknown>(`/api/appliances/${applianceId}/ports`, { method: "POST", json: input });
  return AppliancePortSchema.parse(data);
}

export async function deleteAppliancePort(applianceId: string, portId: string): Promise<void> {
  await apiFetch(`/api/appliances/${applianceId}/ports/${portId}`, { method: "DELETE" });
}

export async function updateAppliancePort(
  applianceId: string,
  portId: string,
  input: AppliancePortPatch,
): Promise<AppliancePort> {
  const data = await apiFetch<unknown>(
    `/api/appliances/${applianceId}/ports/${portId}`,
    { method: "PUT", json: input },
  );
  return AppliancePortSchema.parse(data);
}

/** Give a group of ports the same PoE, all or none (#583). */
export async function updatePortsPoe(
  applianceId: string,
  input: { port_ids: string[]; poe: boolean; poe_standard: PoeStandard | null },
): Promise<NetworkAppliance> {
  const data = await apiFetch<unknown>(`/api/appliances/${applianceId}/ports-poe`, { method: "PUT", json: input });
  return NetworkApplianceSchema.parse(data);
}

/** Change the VLANs of a group of ports, all or none (#632). What is left out
 *  stays; the tagged ones are set, added or taken off, one of the three. */
export async function updatePortsVlans(
  applianceId: string,
  input: {
    port_ids: string[];
    untagged_vlan?: number | null;
    tagged_vlans?: string | null;
    add_tagged?: string;
    remove_tagged?: string;
  },
): Promise<NetworkAppliance> {
  const data = await apiFetch<unknown>(`/api/appliances/${applianceId}/ports-vlans`, { method: "PUT", json: input });
  return NetworkApplianceSchema.parse(data);
}

/** Record a group of ports as turned off on the device, or on again, all or
 *  none (#707). */
export async function updatePortsDisabled(
  applianceId: string,
  input: { port_ids: string[]; disabled: boolean },
): Promise<NetworkAppliance> {
  const data = await apiFetch<unknown>(`/api/appliances/${applianceId}/ports-disabled`, { method: "PUT", json: input });
  return NetworkApplianceSchema.parse(data);
}

/** Record (or replace) the Internet line of a WAN port (#361). */
export async function setPortUplink(
  applianceId: string,
  portId: string,
  input: UplinkInput & { make_wan?: boolean },
): Promise<Uplink> {
  const data = await apiFetch<unknown>(`/api/appliances/${applianceId}/ports/${portId}/uplink`, { method: "PUT", json: input });
  return UplinkSchema.parse(data);
}

/** Remove a port's line; its public addresses go with it, unless kept at the
 *  site, on no line and on nobody. */
export async function deletePortUplink(applianceId: string, portId: string, keepAddresses = false): Promise<void> {
  const query = keepAddresses ? "?keep_addresses=true" : "";
  await apiFetch(`/api/appliances/${applianceId}/ports/${portId}/uplink${query}`, { method: "DELETE" });
}

// ---- Links / connections --------------------------------------------

export interface ApplianceLinkInput {
  peer_port_id?: string | null;
  peer_interface_id?: string | null;
  /** What it passes through (#749), from the port outwards. */
  path?: PathStepInput[];
}

export async function linkPort(
  applianceId: string,
  portId: string,
  input: ApplianceLinkInput,
): Promise<ApplianceLink> {
  const data = await apiFetch<unknown>(
    `/api/appliances/${applianceId}/ports/${portId}/link`,
    { method: "POST", json: input },
  );
  return ApplianceLinkSchema.parse(data);
}

export async function unlinkPort(
  applianceId: string,
  portId: string,
): Promise<void> {
  await apiFetch(`/api/appliances/${applianceId}/ports/${portId}/link`, {
    method: "DELETE",
  });
}

export async function listApplianceLinks(): Promise<ApplianceLink[]> {
  const data = await apiFetch<unknown>("/api/appliance-links");
  return z.array(ApplianceLinkSchema).parse(data);
}

/** The cables of one host's interfaces. */
export async function listHostApplianceLinks(hostId: string): Promise<ApplianceLink[]> {
  const data = await apiFetch<unknown>("/api/appliance-links", { query: { host_id: hostId } });
  return z.array(ApplianceLinkSchema).parse(data);
}
