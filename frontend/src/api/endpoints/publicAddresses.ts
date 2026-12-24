import { apiFetch } from "@/api/client";
import { PublicAddress, PublicAddressCreate, PublicAddressSchema, PublicAddressUpdate } from "@/api/schemas";

// Reading them is not here: the site, host and appliance overviews carry the
// composed list (`PublicAddressRow`), which is what every page draws.

export async function createPublicAddress(input: PublicAddressCreate): Promise<PublicAddress> {
  const data = await apiFetch<unknown>("/api/public-addresses", {
    method: "POST",
    json: input,
  });
  return PublicAddressSchema.parse(data);
}

export async function updatePublicAddress(id: string, input: PublicAddressUpdate): Promise<PublicAddress> {
  const data = await apiFetch<unknown>(`/api/public-addresses/${id}`, {
    method: "PUT",
    json: input,
  });
  return PublicAddressSchema.parse(data);
}

export async function deletePublicAddress(id: string): Promise<void> {
  await apiFetch(`/api/public-addresses/${id}`, { method: "DELETE" });
}
