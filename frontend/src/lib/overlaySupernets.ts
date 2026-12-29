import type { Network, Overlay, OverlayRoute } from "@/api/schemas";
import i18n from "@/i18n";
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

/** The fields the rules below read. Structural, so a full `OverlayRoute` and
 *  the site overview's grouped routes (`overlay_routes`, adapted with their
 *  `site_id` and `enabled: true`) both go through the SAME rule. */
export type RouteLike = Pick<OverlayRoute, "enabled" | "network_id" | "subnet" | "site_id" | "overlay_id">;
type OverlayLike = Pick<Overlay, "id" | "name" | "provider">;
type NetworkLike = Pick<Network, "id" | "site_id" | "subnet">;

/** Advertised ranges that name no network, matched to the site's networks by
 *  containment — the same rule topology.py applies server-side. A range two
 *  virtual networks of the site both have names neither (#724): both are in it. */
export function deriveSupernets(routes: RouteLike[], overlays: OverlayLike[], networks: NetworkLike[]): Supernet[] {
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
      .filter(({ p }) => p && p.startInt >= range.startInt && p.endInt <= range.endInt && p.prefix >= range.prefix)
      .sort((a, b) => a.p!.startInt - b.p!.startInt)
      .map(({ n }) => n.id);
    if (inside.length === 0) continue;
    const ov = overlayById.get(r.overlay_id);
    out.set(key, {
      key, subnet: r.subnet, siteId: r.site_id, overlayId: r.overlay_id,
      overlayName: ov?.name ?? i18n.t("sites:supernets.overlayFallback"), provider: ov?.provider ?? "", networkIds: inside,
    });
  }
  return Array.from(out.values());
}

export const advertisedNetworkIds = (routes: RouteLike[]) =>
  new Set(routes.filter((r) => r.enabled && r.network_id).map((r) => r.network_id as string));

export const overlayNetworkIds = (overlays: Overlay[]) =>
  new Set(overlays.filter((o) => o.network_id).map((o) => o.network_id as string));

/** Nested supernets (10.0.0.0/8 around 10.10.0.0/16) both list the inner
 *  networks: each network goes under the MOST SPECIFIC supernet that lists
 *  it, so it is rendered exactly once. Returns network id → supernet key;
 *  a network no supernet lists is absent. On equal prefixes the first
 *  supernet in `supernets` order wins. */
export function supernetOwners(
  networks: Pick<Network, "id">[],
  supernets: Pick<Supernet, "key" | "subnet" | "networkIds">[],
): Map<string, string> {
  const ranked = supernets.map((s) => ({ key: s.key, prefix: parseSubnet(s.subnet)?.prefix ?? -1, ids: new Set(s.networkIds) }));
  const owner = new Map<string, string>();
  for (const n of networks) {
    let best: { key: string; prefix: number } | null = null;
    for (const { key, prefix, ids } of ranked) {
      if (!ids.has(n.id)) continue;
      if (!best || prefix > best.prefix) best = { key, prefix };
    }
    if (best) owner.set(n.id, best.key);
  }
  return owner;
}
