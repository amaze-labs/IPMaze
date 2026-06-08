import { z } from "zod";
import { apiFetch } from "@/api/client";
import { HostLink, HostLinkSchema } from "@/api/schemas";

// Host-to-host physical links (#74): a cable directly between two host
// interfaces. Created/removed from the interface side; listed flat for the
// topology view and the "cabled" display set.

export async function linkInterface(
  interfaceId: string,
  peerInterfaceId: string,
): Promise<HostLink> {
  const data = await apiFetch<unknown>(`/api/interfaces/${interfaceId}/link`, {
    method: "POST",
    json: { peer_interface_id: peerInterfaceId },
  });
  return HostLinkSchema.parse(data);
}

export async function unlinkInterface(interfaceId: string): Promise<void> {
  await apiFetch(`/api/interfaces/${interfaceId}/link`, { method: "DELETE" });
}

export async function listHostLinks(): Promise<HostLink[]> {
  const data = await apiFetch<unknown>("/api/host-links");
  return z.array(HostLinkSchema).parse(data);
}
