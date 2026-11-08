import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  MeshSiteSchema,
  OverlayRouteSchema,
  OverlaySchema,
  type MeshSite,
  type MeshSiteIn,
  type Overlay,
  type OverlayRoute,
} from "@/api/schemas";

export async function listOverlays(): Promise<Overlay[]> {
  const data = await apiFetch<unknown>("/api/overlays");
  return z.array(OverlaySchema).parse(data);
}

export async function getOverlay(id: string): Promise<Overlay> {
  const data = await apiFetch<unknown>(`/api/overlays/${id}`);
  return OverlaySchema.parse(data);
}

/** A mesh made by hand (#343). With a `subnet`, the backend creates the
 *  overlay's site-less mesh network in the same transaction. */
export type OverlayCreate = {
  name: string;
  provider: string;
  subnet?: string | null;
  description?: string | null;
};

/** `subnet` moves the mesh range (409 when an address would fall outside
 *  it); `subnet: null` on a mesh is a 409. */
export type OverlayUpdate = Partial<OverlayCreate>;

export async function createOverlay(body: OverlayCreate): Promise<Overlay> {
  const data = await apiFetch<unknown>("/api/overlays", { method: "POST", json: body });
  return OverlaySchema.parse(data);
}

export async function updateOverlay(id: string, body: OverlayUpdate): Promise<Overlay> {
  const data = await apiFetch<unknown>(`/api/overlays/${id}`, { method: "PUT", json: body });
  return OverlaySchema.parse(data);
}

/** Also deletes its mesh network and the interfaces on it. */
export async function deleteOverlay(id: string): Promise<void> {
  await apiFetch(`/api/overlays/${id}`, { method: "DELETE" });
}

export async function listOverlayRoutes(overlayId: string): Promise<OverlayRoute[]> {
  const data = await apiFetch<unknown>(`/api/overlays/${overlayId}/routes`);
  return z.array(OverlayRouteSchema).parse(data);
}

/** Every site's part of one mesh (#343): its routing peers and what it
 *  exposes. */
export async function listMeshSites(overlayId: string): Promise<MeshSite[]> {
  const data = await apiFetch<unknown>(`/api/overlays/${overlayId}/sites`);
  return z.array(MeshSiteSchema).parse(data);
}

/** Sets a site's routing peers and exposed entries on a mesh in one call
 *  (the whole set: what is left out is removed). 409 for an overlay an
 *  integration manages. */
export async function putMeshSite(
  overlayId: string,
  siteId: string,
  body: MeshSiteIn,
): Promise<MeshSite> {
  const data = await apiFetch<unknown>(`/api/overlays/${overlayId}/sites/${siteId}`, {
    method: "PUT",
    json: body,
  });
  return MeshSiteSchema.parse(data);
}

export async function deleteMeshSite(overlayId: string, siteId: string): Promise<void> {
  await apiFetch(`/api/overlays/${overlayId}/sites/${siteId}`, { method: "DELETE" });
}
