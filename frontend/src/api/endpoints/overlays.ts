import { z } from "zod";
import { apiFetch } from "@/api/client";
import { OverlayRouteSchema, OverlaySchema, type Overlay, type OverlayRoute } from "@/api/schemas";

export async function listOverlays(): Promise<Overlay[]> {
  const data = await apiFetch<unknown>("/api/overlays");
  return z.array(OverlaySchema).parse(data);
}

export async function listOverlayRoutes(overlayId: string): Promise<OverlayRoute[]> {
  const data = await apiFetch<unknown>(`/api/overlays/${overlayId}/routes`);
  return z.array(OverlayRouteSchema).parse(data);
}
