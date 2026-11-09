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
  ApplianceOverview,
  ApplianceOverviewSchema,
  PortMedia,
  PortRole,
  PortSpeed,
  Uplink,
  UplinkSchema,
  UplinkWrite,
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

export async function getAppliance(id: string): Promise<NetworkAppliance> {
  const data = await apiFetch<unknown>(`/api/appliances/${id}`);
  return NetworkApplianceSchema.parse(data);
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
  number: number;
  label?: string | null;
  speed?: PortSpeed | null;
  media?: PortMedia | null;
  poe?: boolean;
  role?: PortRole;
}

export type AppliancePortPatch = Partial<AppliancePortInput>;

export async function listAppliancePorts(
  applianceId: string,
): Promise<AppliancePort[]> {
  const data = await apiFetch<unknown>(
    `/api/appliances/${applianceId}/ports`,
  );
  return z.array(AppliancePortSchema).parse(data);
}

export async function createAppliancePort(
  applianceId: string,
  input: AppliancePortInput,
): Promise<AppliancePort> {
  const data = await apiFetch<unknown>(
    `/api/appliances/${applianceId}/ports`,
    { method: "POST", json: input },
  );
  return AppliancePortSchema.parse(data);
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

/** Record (or replace) the Internet line of a WAN port (#361). */
export async function setPortUplink(applianceId: string, portId: string, input: UplinkWrite): Promise<Uplink> {
  const data = await apiFetch<unknown>(`/api/appliances/${applianceId}/ports/${portId}/uplink`, { method: "PUT", json: input });
  return UplinkSchema.parse(data);
}

export async function deletePortUplink(applianceId: string, portId: string): Promise<void> {
  await apiFetch(`/api/appliances/${applianceId}/ports/${portId}/uplink`, { method: "DELETE" });
}

export async function deleteAppliancePort(
  applianceId: string,
  portId: string,
): Promise<void> {
  await apiFetch(`/api/appliances/${applianceId}/ports/${portId}`, {
    method: "DELETE",
  });
}

// ---- Links / connections --------------------------------------------

export interface ApplianceLinkInput {
  peer_port_id?: string | null;
  peer_interface_id?: string | null;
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
