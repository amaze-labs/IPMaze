import { z } from "zod";
import { apiFetch } from "@/api/client";
import {
  MeshSiteSchema,
  OverlayMemberSchema,
  OverlayRouteSchema,
  OverlaySchema,
  type MeshSite,
  type MeshSiteIn,
  type Overlay,
  type OverlayMember,
  type OverlayMemberKind,
  type OverlayRoute,
  type OverlayTopology,
} from "@/api/schemas";

export async function listOverlays(): Promise<Overlay[]> {
  const data = await apiFetch<unknown>("/api/overlays");
  return z.array(OverlaySchema).parse(data);
}

/** A mesh made by hand (#343). With a `subnet`, the backend creates the
 *  overlay's site-less mesh network in the same transaction. */
export type OverlayCreate = {
  name: string;
  provider: string;
  topology?: OverlayTopology;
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

/** What the SPA edits of one route (#401); its subnet, site and router come
 *  from the mesh dialog. */
export type OverlayRouteUpdate = { metric?: number; masquerade?: boolean; enabled?: boolean };

export async function updateOverlayRoute(
  overlayId: string,
  routeId: string,
  body: OverlayRouteUpdate,
): Promise<OverlayRoute> {
  const data = await apiFetch<unknown>(`/api/overlays/${overlayId}/routes/${routeId}`, { method: "PUT", json: body });
  return OverlayRouteSchema.parse(data);
}

export async function listOverlayMembers(overlayId: string): Promise<OverlayMember[]> {
  const data = await apiFetch<unknown>(`/api/overlays/${overlayId}/members`);
  return z.array(OverlayMemberSchema).parse(data);
}

/** A member the SPA writes (#401): a device with a name and a kind, a host
 *  in the inventory or not, and (without a host) its address on the mesh. */
export type OverlayMemberWrite = {
  name: string;
  kind: OverlayMemberKind;
  host_id?: string | null;
  overlay_ip?: string | null;
};

export async function createOverlayMember(overlayId: string, body: OverlayMemberWrite): Promise<OverlayMember> {
  const data = await apiFetch<unknown>(`/api/overlays/${overlayId}/members`, { method: "POST", json: body });
  return OverlayMemberSchema.parse(data);
}

export async function updateOverlayMember(
  overlayId: string,
  memberId: string,
  body: Partial<OverlayMemberWrite>,
): Promise<OverlayMember> {
  const data = await apiFetch<unknown>(`/api/overlays/${overlayId}/members/${memberId}`, { method: "PUT", json: body });
  return OverlayMemberSchema.parse(data);
}

/** Its routes go with it (a router's are its site's entries). */
export async function deleteOverlayMember(overlayId: string, memberId: string): Promise<void> {
  await apiFetch(`/api/overlays/${overlayId}/members/${memberId}`, { method: "DELETE" });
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
