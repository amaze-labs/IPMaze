import { apiFetch } from "@/api/client";
import { IpReservation, IpReservationSchema } from "@/api/schemas";

/** #246. A reservation is used space: every write invalidates `["networks"]`
 *  (usage, addresses) and `["sites"]` (the site overview's allocation). */
export async function createReservation(input: { network_id: string; ip: string; note: string }): Promise<IpReservation> {
  return IpReservationSchema.parse(await apiFetch<unknown>("/api/reservations", { method: "POST", json: input }));
}

export async function updateReservation(id: string, note: string): Promise<IpReservation> {
  return IpReservationSchema.parse(await apiFetch<unknown>(`/api/reservations/${id}`, { method: "PUT", json: { note } }));
}

export async function deleteReservation(id: string): Promise<void> {
  await apiFetch(`/api/reservations/${id}`, { method: "DELETE" });
}
