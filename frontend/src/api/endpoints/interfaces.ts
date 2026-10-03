import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  Interface,
  InterfaceCreate,
  InterfaceSchema,
  InterfaceUpdate,
} from "@/api/schemas";

export async function listInterfaces(): Promise<Interface[]> {
  const data = await apiFetch<unknown>("/api/interfaces");
  return z.array(InterfaceSchema).parse(data);
}

export async function getInterface(id: string): Promise<Interface> {
  const data = await apiFetch<unknown>(`/api/interfaces/${id}`);
  return InterfaceSchema.parse(data);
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

export async function deleteInterface(id: string): Promise<void> {
  await apiFetch(`/api/interfaces/${id}`, { method: "DELETE" });
}
