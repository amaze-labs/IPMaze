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
