import type { Network, Overlay, OverlayRoute } from "@/api/schemas";
import { parseSubnet } from "@/lib/subnet";

export interface Supernet {
  key: string;
  subnet: string;
  siteId: string;
  overlayId: string;
  overlayName: string;
  provider: string;
  networkIds: string[];
}

/** Advertised ranges with no exact network, matched to the site's networks by
 *  containment — the same rule topology.py applies server-side. */
export function deriveSupernets(routes: OverlayRoute[], overlays: Overlay[], networks: Network[]): Supernet[] {
  const overlayById = new Map(overlays.map((o) => [o.id, o]));
  const out = new Map<string, Supernet>();
  for (const r of routes) {
    if (!r.enabled || r.network_id) continue;
    const range = parseSubnet(r.subnet);
    if (!range) continue;
    const key = `${r.subnet}@${r.site_id}`;
    if (out.has(key)) continue;
    const inside = networks
      .filter((n) => n.site_id === r.site_id)
      .map((n) => ({ n, p: parseSubnet(n.subnet) }))
      .filter(({ p }) => p && p.startInt >= range.startInt && p.endInt <= range.endInt && p.prefix > range.prefix)
      .sort((a, b) => a.p!.startInt - b.p!.startInt)
      .map(({ n }) => n.id);
    if (inside.length === 0) continue;
    const ov = overlayById.get(r.overlay_id);
    out.set(key, {
      key, subnet: r.subnet, siteId: r.site_id, overlayId: r.overlay_id,
      overlayName: ov?.name ?? "overlay", provider: ov?.provider ?? "", networkIds: inside,
    });
  }
  return Array.from(out.values());
}

export const advertisedNetworkIds = (routes: OverlayRoute[]) =>
  new Set(routes.filter((r) => r.enabled && r.network_id).map((r) => r.network_id as string));

export const overlayNetworkIds = (overlays: Overlay[]) =>
  new Set(overlays.filter((o) => o.network_id).map((o) => o.network_id as string));
