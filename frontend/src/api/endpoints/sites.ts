import { z } from "zod";
import { ApiError, apiFetch } from "@/api/client";
import {
  Site,
  SiteCreate,
  SiteOverview,
  SiteOverviewSchema,
  SiteSchema,
  SiteSpeedtest,
  SiteSpeedtestSchema,
  SiteUpdate,
} from "@/api/schemas";

export async function listSites(): Promise<Site[]> {
  const data = await apiFetch<unknown>("/api/sites");
  return z.array(SiteSchema).parse(data);
}

export async function getSite(id: string): Promise<Site> {
  const data = await apiFetch<unknown>(`/api/sites/${id}`);
  return SiteSchema.parse(data);
}

/** React Query keys of the overview read model. Nested under ["sites"] on
 *  purpose: every existing `["sites"]` invalidation (site create / edit /
 *  delete, network moves) refreshes the overview too, and a write that only
 *  changes what it aggregates (a site VPN, …) invalidates this prefix, which
 *  covers the list and every single-site entry. */
export const SITES_OVERVIEW_KEY = ["sites", "overview"] as const;
export const siteOverviewKey = (id: string) => [...SITES_OVERVIEW_KEY, id] as const;

/** Aggregated rows for every site in scope (GET /api/sites/overview). */
export async function listSitesOverview(): Promise<SiteOverview[]> {
  const data = await apiFetch<unknown>("/api/sites/overview");
  return z.array(SiteOverviewSchema).parse(data);
}

/** One site's aggregated row. The backend answers 404 for a missing or
 *  foreign id; that ApiError propagates to the caller. */
export async function getSiteOverview(id: string): Promise<SiteOverview> {
  const data = await apiFetch<unknown>(
    `/api/sites/overview?site_id=${encodeURIComponent(id)}`,
  );
  const rows = z.array(SiteOverviewSchema).parse(data);
  if (rows.length === 0) throw new ApiError(404, "Site not found");
  return rows[0];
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

export async function listSiteSpeedtests(
  siteId: string,
  opts?: { limit?: number; since?: string }
): Promise<SiteSpeedtest[]> {
  const params = new URLSearchParams();
  if (opts?.limit != null) params.set("limit", String(opts.limit));
  if (opts?.since) params.set("since", opts.since);
  const qs = params.toString();
  const data = await apiFetch<unknown>(
    `/api/sites/${siteId}/speedtests${qs ? `?${qs}` : ""}`
  );
  return z.array(SiteSpeedtestSchema).parse(data);
}
