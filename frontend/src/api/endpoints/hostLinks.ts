import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  HostLink,
  HostLinkSchema,
  InterfaceBridge,
  InterfaceBridgeSchema,
  PathStepInput,
} from "@/api/schemas";

// Host-to-host physical links (#74): a cable directly between two host
// interfaces. Created/removed from the interface side; listed flat for the
// topology view and the "cabled" display set.

export async function linkInterface(
  interfaceId: string,
  peerInterfaceId: string,
  path: PathStepInput[] = [],
): Promise<HostLink> {
  const data = await apiFetch<unknown>(`/api/interfaces/${interfaceId}/link`, {
    method: "POST",
    json: { peer_interface_id: peerInterfaceId, path },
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

// Interface→bridge attachments (#75): a VM interface attached to a bridge
// interface on one of its parent nodes. Many-to-many.

export async function attachBridge(
  vmInterfaceId: string,
  bridgeInterfaceId: string,
): Promise<InterfaceBridge> {
  const data = await apiFetch<unknown>(
    `/api/interfaces/${vmInterfaceId}/bridge`,
    { method: "POST", json: { bridge_interface_id: bridgeInterfaceId } },
  );
  return InterfaceBridgeSchema.parse(data);
}

export async function detachBridge(
  vmInterfaceId: string,
  bridgeInterfaceId: string,
): Promise<void> {
  await apiFetch(
    `/api/interfaces/${vmInterfaceId}/bridge/${bridgeInterfaceId}`,
    { method: "DELETE" },
  );
}

export async function listInterfaceBridges(): Promise<InterfaceBridge[]> {
  const data = await apiFetch<unknown>("/api/interface-bridges");
  return z.array(InterfaceBridgeSchema).parse(data);
}

/** The ones with an end on this host, the VM's or the bridge's. */
export async function listHostBridges(hostId: string): Promise<InterfaceBridge[]> {
  const data = await apiFetch<unknown>("/api/interface-bridges", { query: { host_id: hostId } });
  return z.array(InterfaceBridgeSchema).parse(data);
}
