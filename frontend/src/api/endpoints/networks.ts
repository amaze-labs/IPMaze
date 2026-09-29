import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  Network,
  NetworkAddressSchema,
  NetworkCreate,
  NetworkSchema,
  NetworkUpdate,
  NetworkUsageSchema,
  type NetworkAddress,
  type NetworkUsage,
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

// Per-network allocation counts for the split view's list and utilization
// card. `next_ip` is the same answer as getNextIp, null when full.
export async function listNetworkUsage(): Promise<NetworkUsage[]> {
  const data = await apiFetch<unknown>("/api/networks/usage");
  return z.array(NetworkUsageSchema).parse(data);
}

// The allocated addresses of one network, sorted numerically server-side.
export async function listNetworkAddresses(networkId: string): Promise<NetworkAddress[]> {
  const data = await apiFetch<unknown>(`/api/networks/${networkId}/addresses`);
  return z.array(NetworkAddressSchema).parse(data);
}
