import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  NetworkAppliance,
  NetworkApplianceSchema,
  ApplianceCreate,
  ApplianceUpdate,
  AppliancePort,
  AppliancePortSchema,
  ApplianceLink,
  ApplianceLinkSchema,
  PortMedia,
  PortRole,
  PortSpeed,
} from "@/api/schemas";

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
