import { z } from "zod";
import { apiFetch } from "@/api/client";
import { InLineDeviceSchema, InLineOverviewSchema, type InLineDevice, type InLineOverview, type InLineWrite } from "@/api/schemas";

/** Under `["in-line-devices"]`, so invalidating that covers it. */
export const IN_LINE_OVERVIEW_KEY = ["in-line-devices", "overview"] as const;
export const inLineOverviewKey = (id: string) => ["in-line-devices", "overview", id] as const;

/** Every device with what passes through it. */
export async function listInLineOverview(): Promise<InLineOverview[]> {
  const data = await apiFetch<unknown>("/api/in-line-devices/overview");
  return z.array(InLineOverviewSchema).parse(data);
}

/** One device: the same read, narrowed. */
export async function getInLineOverview(id: string): Promise<InLineOverview | null> {
  const data = await apiFetch<unknown>(`/api/in-line-devices/overview?device_id=${encodeURIComponent(id)}`);
  return z.array(InLineOverviewSchema).parse(data)[0] ?? null;
}

export async function createInLineDevice(input: InLineWrite): Promise<InLineDevice> {
  const data = await apiFetch<unknown>("/api/in-line-devices", { method: "POST", json: input });
  return InLineDeviceSchema.parse(data);
}

export async function updateInLineDevice(id: string, input: InLineWrite): Promise<InLineDevice> {
  const data = await apiFetch<unknown>(`/api/in-line-devices/${encodeURIComponent(id)}`, { method: "PUT", json: input });
  return InLineDeviceSchema.parse(data);
}

/** What passes through it stays, and loses this step. */
export async function deleteInLineDevice(id: string): Promise<void> {
  await apiFetch(`/api/in-line-devices/${encodeURIComponent(id)}`, { method: "DELETE" });
}
