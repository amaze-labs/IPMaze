import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  Cluster,
  ClusterCreate,
  ClusterSchema,
  ClusterUpdate,
} from "@/api/schemas";

export async function listClusters(): Promise<Cluster[]> {
  const data = await apiFetch<unknown>("/api/clusters");
  return z.array(ClusterSchema).parse(data);
}

export async function getCluster(id: string): Promise<Cluster> {
  const data = await apiFetch<unknown>(`/api/clusters/${id}`);
  return ClusterSchema.parse(data);
}

export async function createCluster(input: ClusterCreate): Promise<Cluster> {
  const data = await apiFetch<unknown>("/api/clusters", {
    method: "POST",
    json: input,
  });
  return ClusterSchema.parse(data);
}

export async function updateCluster(
  id: string,
  input: ClusterUpdate
): Promise<Cluster> {
  const data = await apiFetch<unknown>(`/api/clusters/${id}`, {
    method: "PUT",
    json: input,
  });
  return ClusterSchema.parse(data);
}

export async function deleteCluster(id: string): Promise<void> {
  await apiFetch(`/api/clusters/${id}`, { method: "DELETE" });
}
