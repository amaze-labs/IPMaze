import { z } from "zod";
import { apiFetch } from "@/api/client";
import { Site, SiteCreate, SiteSchema, SiteUpdate } from "@/api/schemas";

export async function listSites(): Promise<Site[]> {
  const data = await apiFetch<unknown>("/api/sites");
  return z.array(SiteSchema).parse(data);
}

export async function getSite(id: string): Promise<Site> {
  const data = await apiFetch<unknown>(`/api/sites/${id}`);
  return SiteSchema.parse(data);
}

export async function createSite(input: SiteCreate): Promise<Site> {
  const data = await apiFetch<unknown>("/api/sites", { method: "POST", json: input });
  return SiteSchema.parse(data);
}

export async function updateSite(id: string, input: SiteUpdate): Promise<Site> {
  const data = await apiFetch<unknown>(`/api/sites/${id}`, { method: "PUT", json: input });
  return SiteSchema.parse(data);
}

export async function deleteSite(id: string): Promise<void> {
  await apiFetch(`/api/sites/${id}`, { method: "DELETE" });
}
