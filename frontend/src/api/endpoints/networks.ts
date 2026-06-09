import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  Network,
  NetworkCreate,
  NetworkSchema,
  NetworkUpdate,
} from "@/api/schemas";

export async function listNetworks(): Promise<Network[]> {
  const data = await apiFetch<unknown>("/api/networks");
  return z.array(NetworkSchema).parse(data);
}

export async function getNetwork(id: string): Promise<Network> {
  const data = await apiFetch<unknown>(`/api/networks/${id}`);
  return NetworkSchema.parse(data);
}

export async function createNetwork(input: NetworkCreate): Promise<Network> {
  const data = await apiFetch<unknown>("/api/networks", {
    method: "POST",
    json: input,
  });
  return NetworkSchema.parse(data);
}

export async function updateNetwork(
  id: string,
  input: NetworkUpdate
): Promise<Network> {
  const data = await apiFetch<unknown>(`/api/networks/${id}`, {
    method: "PUT",
    json: input,
  });
  return NetworkSchema.parse(data);
}

export async function deleteNetwork(id: string): Promise<void> {
  await apiFetch(`/api/networks/${id}`, { method: "DELETE" });
}

const NextIpSchema = z.object({ ip: z.string() });

// The authoritative first-free address in a network (409 when full) — the
// interface form auto-fills the IP from this on network selection.
export async function getNextIp(networkId: string): Promise<{ ip: string }> {
  const data = await apiFetch<unknown>(`/api/networks/${networkId}/next-ip`);
  return NextIpSchema.parse(data);
}
