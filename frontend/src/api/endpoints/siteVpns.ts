import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  SiteVpn,
  SiteVpnCreate,
  SiteVpnSchema,
  SiteVpnUpdate,
} from "@/api/schemas";

export async function listSiteVpns(siteId?: string): Promise<SiteVpn[]> {
  const qs = siteId ? `?site_id=${encodeURIComponent(siteId)}` : "";
  const data = await apiFetch<unknown>(`/api/site-vpns${qs}`);
  return z.array(SiteVpnSchema).parse(data);
}

export async function createSiteVpn(input: SiteVpnCreate): Promise<SiteVpn> {
  const data = await apiFetch<unknown>("/api/site-vpns", {
    method: "POST",
    json: input,
  });
  return SiteVpnSchema.parse(data);
}

export async function updateSiteVpn(
  id: string,
  input: SiteVpnUpdate
): Promise<SiteVpn> {
  const data = await apiFetch<unknown>(`/api/site-vpns/${id}`, {
    method: "PUT",
    json: input,
  });
  return SiteVpnSchema.parse(data);
}

export async function deleteSiteVpn(id: string): Promise<void> {
  await apiFetch(`/api/site-vpns/${id}`, { method: "DELETE" });
}
