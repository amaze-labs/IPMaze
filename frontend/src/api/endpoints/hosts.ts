import { z } from "zod";
import { apiFetch } from "@/api/client";
import { Host, HostCreate, HostSchema, HostUpdate } from "@/api/schemas";

export async function listHosts(): Promise<Host[]> {
  const data = await apiFetch<unknown>("/api/hosts");
  return z.array(HostSchema).parse(data);
}

export async function getHost(id: string): Promise<Host> {
  const data = await apiFetch<unknown>(`/api/hosts/${id}`);
  return HostSchema.parse(data);
}

export async function createHost(input: HostCreate): Promise<Host> {
  const data = await apiFetch<unknown>("/api/hosts", {
    method: "POST",
    json: input,
  });
  return HostSchema.parse(data);
}

export async function updateHost(id: string, input: HostUpdate): Promise<Host> {
  const data = await apiFetch<unknown>(`/api/hosts/${id}`, {
    method: "PUT",
    json: input,
  });
  return HostSchema.parse(data);
}

export async function deleteHost(id: string): Promise<void> {
  await apiFetch(`/api/hosts/${id}`, { method: "DELETE" });
}
