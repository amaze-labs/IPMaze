import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  Interface,
  InterfaceCreate,
  InterfaceSchema,
  InterfaceUpdate,
  Uplink,
  UplinkSchema,
  UplinkInput,
} from "@/api/schemas";

export async function listInterfaces(): Promise<Interface[]> {
  const data = await apiFetch<unknown>("/api/interfaces");
  return z.array(InterfaceSchema).parse(data);
}

/** One host's, in its own order. */
export async function listHostInterfaces(hostId: string): Promise<Interface[]> {
  const data = await apiFetch<unknown>("/api/interfaces", { query: { host_id: hostId } });
  return z.array(InterfaceSchema).parse(data);
}

export async function createInterface(input: InterfaceCreate): Promise<Interface> {
  const data = await apiFetch<unknown>("/api/interfaces", {
    method: "POST",
    json: input,
  });
  return InterfaceSchema.parse(data);
}

export async function updateInterface(
  id: string,
  input: InterfaceUpdate
): Promise<Interface> {
  const data = await apiFetch<unknown>(`/api/interfaces/${id}`, {
    method: "PUT",
    json: input,
  });
  return InterfaceSchema.parse(data);
}

/** Put a host's interfaces in this order (#199): every interface of the
 *  host, each once, first to last. */
export async function setHostInterfaceOrder(hostId: string, interfaceIds: string[]): Promise<Interface[]> {
  const data = await apiFetch<unknown>(`/api/hosts/${hostId}/interfaces/order`, {
    method: "PUT",
    json: { interface_ids: interfaceIds },
  });
  return z.array(InterfaceSchema).parse(data);
}

/** Record (or replace) the Internet line of a host's interface. */
export async function setInterfaceUplink(id: string, input: UplinkInput): Promise<Uplink> {
  const data = await apiFetch<unknown>(`/api/interfaces/${id}/uplink`, { method: "PUT", json: input });
  return UplinkSchema.parse(data);
}

export async function deleteInterfaceUplink(id: string, keepAddresses = false): Promise<void> {
  const query = keepAddresses ? "?keep_addresses=true" : "";
  await apiFetch(`/api/interfaces/${id}/uplink${query}`, { method: "DELETE" });
}

export async function deleteInterface(id: string): Promise<void> {
  await apiFetch(`/api/interfaces/${id}`, { method: "DELETE" });
}
