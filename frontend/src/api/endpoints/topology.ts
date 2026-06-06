import { apiFetch } from "@/api/client";
import { TopologyResponse, TopologyResponseSchema } from "@/api/schemas";

/**
 * Fetch the read-only topology graph for the active scope.
 *
 * `siteId` and `networkId` are mutually exclusive (the backend 422s if both
 * are sent). Omit both for the whole in-scope graph.
 */
export async function getTopology(opts?: {
  siteId?: string;
  networkId?: string;
}): Promise<TopologyResponse> {
  const data = await apiFetch<unknown>("/api/topology", {
    query: {
      site_id: opts?.siteId,
      network_id: opts?.networkId,
    },
  });
  return TopologyResponseSchema.parse(data);
}
