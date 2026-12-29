/**
 * What the Home's two drawings of the sites share (#239, #572): the map
 * (`HomeMap`) and the logical view (`SiteDiagram`). No Leaflet here, nor in
 * anything it imports: the logical view must open without loading a map.
 */
import i18n from "@/i18n";
import type { SiteColor } from "@/api/schemas";
import { overlap, type Box } from "@/lib/mapGroups";

export interface MapSite {
  id: string;
  name: string;
  emoji: string | null;
  /** Both null for a site nobody placed (#572). */
  lat: number | null;
  lon: number | null;
  /** Read off the region (#717): drawn differently. */
  estimated: boolean;
  hosts: number | null;
  networks: number | null;
  color: SiteColor | null;
}

export type PlacedSite = MapSite & { lat: number; lon: number };

export const isPlaced = (s: MapSite): s is PlacedSite => s.lat != null && s.lon != null;

/** A line between two sites: a site VPN (with its endpoints) or an overlay. */
export interface MapLink {
  a: string;
  b: string;
  /** "ip_a ↔ ip_b" for a VPN; null for an overlay. */
  label: string | null;
}

/** `12 hosts` and `4 nets`, or nothing while the totals are not loaded. */
export function siteTotals(s: MapSite): string[] {
  return s.hosts != null && s.networks != null
    ? [i18n.t("common:counts.hosts", { count: s.hosts }), i18n.t("home:map.nets", { count: s.networks })]
    : [];
}

export const nameOf = (s: MapSite) => (s.emoji ? `${s.emoji} ${s.name}` : s.name);

/** A label's size on screen, estimated (11 px text: ~6.6 px a character). */
export const labelSize = (text: string) => ({ w: text.length * 6.6 + 14, h: 20 });

export interface Joined {
  key: string;
  a: number;
  b: number;
  links: MapLink[];
}

/** Links between two nodes, one line per pair. Left out: a link inside one
 *  node, and a link to a site that has no node (not placed, on the map). */
export function joinLinks(list: MapLink[], nodeOf: Map<string, number>): Joined[] {
  const out = new Map<string, Joined>();
  for (const l of list) {
    const a = nodeOf.get(l.a);
    const b = nodeOf.get(l.b);
    if (a == null || b == null || a === b) continue;
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    out.set(key, { key, a, b, links: [...(out.get(key)?.links ?? []), l] });
  }
  return [...out.values()];
}

/** A VPN label wants about this much line to sit on (`VPN · a ↔ b`). */
const VPN_LABEL_PX = 220;

/**
 * Picks each VPN's label in turn: in full only on a line long enough for it
 * AND where it covers nothing in `obstacles` and no VPN label picked before
 * it; else just "VPN"; where even that covers something, none (the line says
 * it). Several VPNs on one line are only counted, so never "full".
 */
export function vpnLabelPicker(obstacles: Box[]) {
  const taken = [...obstacles];
  return (links: MapLink[], px: number, mid: { x: number; y: number }): "full" | "short" | null => {
    const tries: ["full" | "short", string][] = [["short", "VPN ·"]];
    if (links.length === 1 && px >= VPN_LABEL_PX) tries.unshift(["full", `VPN · ${links[0].label ?? ""}`]);
    for (const [kind, sample] of tries) {
      const { w, h } = labelSize(sample);
      const box = { x0: mid.x - w / 2, y0: mid.y - h / 2, x1: mid.x + w / 2, y1: mid.y + h / 2 };
      if (taken.some((o) => overlap(box, o))) continue;
      taken.push(box);
      return kind;
    }
    return null;
  };
}

/** What a shortened VPN label says on hover: `Site A ↔ Site B · ip ↔ ip`, one line each. */
export function vpnTooltip(links: MapLink[], byId: Map<string, MapSite>): string {
  const name = (id: string) => byId.get(id)?.name ?? "";
  return links.map((l) => `${name(l.a)} ↔ ${name(l.b)}${l.label ? ` · ${l.label}` : ""}`).join("\n");
}

/** `VPN`, or how many run between the same two nodes. */
export const vpnHead = (count: number) => (count > 1 ? i18n.t("home:map.vpnCount", { count }) : "VPN");
