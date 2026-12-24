import type { Host } from "@/api/schemas";

/**
 * The nodes of a cluster of physical machines, or null for a cluster of
 * anything else (k8s on VMs) and for an empty one. A VM is not a member of
 * such a cluster: it runs on its nodes (#133).
 */
export function clusterNodes(clusterId: string, hosts: Host[]): string[] | null {
  const members = hosts.filter((h) => h.cluster_id === clusterId);
  return members.length > 0 && members.every((h) => h.kind === "physical") ? members.map((h) => h.id) : null;
}
