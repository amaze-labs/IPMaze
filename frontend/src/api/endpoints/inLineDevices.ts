import { z } from "zod";
import { apiFetch } from "@/api/client";
import { getApplianceOverview, setPortUplink } from "@/api/endpoints/appliances";
import { getHostOverview } from "@/api/endpoints/hosts";
import { setInterfaceUplink } from "@/api/endpoints/interfaces";
import {
  InLineDeviceSchema, InLineOverviewSchema, type InLineDevice, type InLineOverview, type InLineWrite, type PathStepInput, type Uplink,
} from "@/api/schemas";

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

/** The end a path is read and written from: a port or an interface, of a
 *  cable or of its Internet line. */
export type PathEnd = { line: boolean } & ({ appliance_id: string; port_id: string } | { host_id: string; interface_id: string });

/** Replace what a cable or a line passes through; empty = nothing. */
export async function setPath(end: PathEnd, path: PathStepInput[]): Promise<void> {
  if (end.line) return setLinePath(end, path);
  const url =
    "port_id" in end
      ? `/api/appliances/${encodeURIComponent(end.appliance_id)}/ports/${encodeURIComponent(end.port_id)}/link/path`
      : `/api/interfaces/${encodeURIComponent(end.interface_id)}/link/path`;
  await apiFetch(url, { method: "PUT", json: { path } });
}

/** A line is written whole: the rest of it is sent back as it is now. Its
 *  addresses stay out, and so stay as they are. */
async function setLinePath(end: PathEnd, path: PathStepInput[]): Promise<void> {
  const write = ({ kind, role, carrier, download_mbps, upload_mbps }: Uplink) => ({ kind, role, carrier, download_mbps, upload_mbps, path });
  if ("port_id" in end) {
    const now = (await getApplianceOverview(end.appliance_id)).ports.find((p) => p.id === end.port_id)?.uplink;
    if (now) await setPortUplink(end.appliance_id, end.port_id, write(now));
  } else {
    const now = (await getHostOverview(end.host_id)).interfaces.find((i) => i.id === end.interface_id)?.uplink;
    if (now) await setInterfaceUplink(end.interface_id, write(now));
  }
}
