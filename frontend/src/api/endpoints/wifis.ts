import { z } from "zod";
import { ApiError, apiFetch } from "@/api/client";
import {
  Wifi,
  WifiCreate,
  WifiOverview,
  WifiOverviewSchema,
  WifiSchema,
  WifiUpdate,
} from "@/api/schemas";

export async function listWifis(): Promise<Wifi[]> {
  const data = await apiFetch<unknown>("/api/wifis");
  return z.array(WifiSchema).parse(data);
}

export async function getWifi(id: string): Promise<Wifi> {
  const data = await apiFetch<unknown>(`/api/wifis/${id}`);
  return WifiSchema.parse(data);
}

// Under `["wifis"]`, so every Wi-Fi write that already invalidates
// `["wifis"]` refreshes the cards and the detail too.
export const WIFIS_OVERVIEW_KEY = ["wifis", "overview"] as const;
export const wifiOverviewKey = (id: string) => [...WIFIS_OVERVIEW_KEY, id] as const;

/** Aggregated rows for every Wi-Fi in scope (GET /api/wifis/overview). */
export async function listWifisOverview(): Promise<WifiOverview[]> {
  const data = await apiFetch<unknown>("/api/wifis/overview");
  return z.array(WifiOverviewSchema).parse(data);
}

/** One Wi-Fi's aggregated row; a missing or foreign id is a 404 ApiError. */
export async function getWifiOverview(id: string): Promise<WifiOverview> {
  const data = await apiFetch<unknown>(
    `/api/wifis/overview?wifi_id=${encodeURIComponent(id)}`,
  );
  const rows = z.array(WifiOverviewSchema).parse(data);
  if (rows.length === 0) throw new ApiError(404, "Wifi not found");
  return rows[0];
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
