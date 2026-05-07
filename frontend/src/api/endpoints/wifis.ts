import { z } from "zod";
import { apiFetch } from "@/api/client";
import { Wifi, WifiCreate, WifiSchema, WifiUpdate } from "@/api/schemas";

export async function listWifis(): Promise<Wifi[]> {
  const data = await apiFetch<unknown>("/api/wifis");
  return z.array(WifiSchema).parse(data);
}

export async function getWifi(id: string): Promise<Wifi> {
  const data = await apiFetch<unknown>(`/api/wifis/${id}`);
  return WifiSchema.parse(data);
}

export async function createWifi(input: WifiCreate): Promise<Wifi> {
  const data = await apiFetch<unknown>("/api/wifis", {
    method: "POST",
    json: input,
  });
  return WifiSchema.parse(data);
}

export async function updateWifi(id: string, input: WifiUpdate): Promise<Wifi> {
  const data = await apiFetch<unknown>(`/api/wifis/${id}`, {
    method: "PUT",
    json: input,
  });
  return WifiSchema.parse(data);
}

export async function deleteWifi(id: string): Promise<void> {
  await apiFetch(`/api/wifis/${id}`, { method: "DELETE" });
}
