import { z } from "zod";
import { apiFetch } from "@/api/client";
import { ScanIgnoreSchema, ScanSchema, type Scan, type ScanIgnore, type ScanIgnoreCreate } from "@/api/schemas";

/** Under `["networks"]`: a write that refreshes the networks refreshes what
 *  the scans found too, so a difference goes with the record it was about. */
export const SCANS_KEY = ["networks", "scans"] as const;

/** #595. The last scan of every network that has one; `scanOf` picks one. */
export async function listScans(): Promise<Scan[]> {
  return z.array(ScanSchema).parse(await apiFetch<unknown>("/api/scans"));
}

/** Forgets what the last scan saw, until the next one. */
export async function deleteScan(networkId: string): Promise<void> {
  await apiFetch(`/api/networks/${networkId}/scan`, { method: "DELETE" });
}

export async function ignoreDevice(networkId: string, input: ScanIgnoreCreate): Promise<ScanIgnore> {
  return ScanIgnoreSchema.parse(
    await apiFetch<unknown>(`/api/networks/${networkId}/scan-ignores`, { method: "POST", json: input }),
  );
}

export async function listAgain(networkId: string, ignoreId: string): Promise<void> {
  await apiFetch(`/api/networks/${networkId}/scan-ignores/${ignoreId}`, { method: "DELETE" });
}
