import { z } from "zod";
import { ApiError, apiFetch } from "@/api/client";
import {
  Host,
  HostCreate,
  HostOverview,
  HostOverviewSchema,
  HostSchema,
  HostUpdate,
  InterfaceCreate,
} from "@/api/schemas";

export async function listHosts(): Promise<Host[]> {
  const data = await apiFetch<unknown>("/api/hosts");
  return z.array(HostSchema).parse(data);
}

/** A cluster's members. */
export async function listClusterHosts(clusterId: string): Promise<Host[]> {
  const data = await apiFetch<unknown>("/api/hosts", { query: { cluster_id: clusterId } });
  return z.array(HostSchema).parse(data);
}

export async function getHost(id: string): Promise<Host> {
  const data = await apiFetch<unknown>(`/api/hosts/${id}`);
  return HostSchema.parse(data);
}

/** `interface`: its first one, saved with it, both or neither (#742). */
export async function createHost(
  input: HostCreate & { interface?: Omit<InterfaceCreate, "host_id"> },
): Promise<Host> {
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

// ---- Aggregated read model (GET /api/hosts/overview) ----

export async function listHostsOverview(): Promise<HostOverview[]> {
  const data = await apiFetch<unknown>("/api/hosts/overview");
  return z.array(HostOverviewSchema).parse(data);
}

/** The hosts with an interface on one network. */
export async function listHostsOverviewOn(networkId: string): Promise<HostOverview[]> {
  const data = await apiFetch<unknown>(`/api/hosts/overview?network_id=${encodeURIComponent(networkId)}`);
  return z.array(HostOverviewSchema).parse(data);
}

/** A host and the ones its page shows: guests and their nodes, its own nodes,
 *  and who is on one of its networks. */
export async function listHostsOverviewAround(hostId: string): Promise<HostOverview[]> {
  const data = await apiFetch<unknown>(`/api/hosts/overview?around_host_id=${encodeURIComponent(hostId)}`);
  return z.array(HostOverviewSchema).parse(data);
}

/** What a site's drawings show: its hosts, the ones on its networks or cabled
 *  to its devices, and the nodes they run on. */
export async function listHostsOverviewAroundSite(siteId: string): Promise<HostOverview[]> {
  const data = await apiFetch<unknown>(`/api/hosts/overview?around_site_id=${encodeURIComponent(siteId)}`);
  return z.array(HostOverviewSchema).parse(data);
}

/** One host's overview row. The endpoint answers 404 for a missing or
 *  foreign id; that ApiError propagates to the caller. */
export async function getHostOverview(id: string): Promise<HostOverview> {
  const data = await apiFetch<unknown>(
    `/api/hosts/overview?host_id=${encodeURIComponent(id)}`,
  );
  const rows = z.array(HostOverviewSchema).parse(data);
  if (rows.length === 0) throw new ApiError(404, "Host not found");
  return rows[0];
}
