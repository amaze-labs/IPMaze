import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  ApplianceLink,
  ApplianceLinkSchema,
  Bond,
  BondCreate,
  BondSchema,
  BondUpdate,
} from "@/api/schemas";

export interface BondQuery {
  appliance_id?: string;
  host_id?: string;
}

export async function listBonds(params: BondQuery = {}): Promise<Bond[]> {
  const data = await apiFetch<unknown>("/api/bonds", {
    query: { appliance_id: params.appliance_id, host_id: params.host_id },
  });
  return z.array(BondSchema).parse(data);
}

export async function getBond(id: string): Promise<Bond> {
  const data = await apiFetch<unknown>(`/api/bonds/${id}`);
  return BondSchema.parse(data);
}

export async function createBond(input: BondCreate): Promise<Bond> {
  const data = await apiFetch<unknown>("/api/bonds", {
    method: "POST",
    json: input,
  });
  return BondSchema.parse(data);
}

export async function updateBond(
  id: string,
  input: BondUpdate,
): Promise<Bond> {
  const data = await apiFetch<unknown>(`/api/bonds/${id}`, {
    method: "PUT",
    json: input,
  });
  return BondSchema.parse(data);
}

export async function deleteBond(id: string): Promise<void> {
  await apiFetch(`/api/bonds/${id}`, { method: "DELETE" });
}

// Result of the bond-to-bond wiring helper.
export interface BondConnectResult {
  created: ApplianceLink[];
  skipped: Array<Record<string, unknown>>;
}

const BondConnectResultSchema = z.object({
  created: z.array(ApplianceLinkSchema),
  skipped: z.array(z.record(z.string(), z.unknown())),
});

export async function connectBond(
  id: string,
  peerBondId: string,
): Promise<BondConnectResult> {
  const data = await apiFetch<unknown>(`/api/bonds/${id}/connect`, {
    method: "POST",
    json: { peer_bond_id: peerBondId },
  });
  return BondConnectResultSchema.parse(data);
}
