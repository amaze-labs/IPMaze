import i18n, { locale } from "@/i18n";
import type { ApplianceOverview, OverviewPort, Uplink, UplinkWrite } from "@/api/schemas";

/**
 * An Internet line (#361), said the one way everywhere: the port inspector,
 * the site page, the drawings and the IP sheet.
 */

/** `Fibre`, `Cellular`, … */
export const uplinkKind = (u: Pick<UplinkWrite, "kind">) => i18n.t(`common:uplink.kind.${u.kind}`);
/** `Primary`, `Failover`, `Load-balanced`. */
export const uplinkRole = (u: Pick<UplinkWrite, "role">) => i18n.t(`common:uplink.role.${u.role}`);

/** `1000/300 Mbit/s`, `150 Mbit/s down`, or null when none is recorded. */
export function uplinkSpeed(u: Pick<UplinkWrite, "download_mbps" | "upload_mbps">): string | null {
  const f = (n: number) => n.toLocaleString(locale(), { maximumFractionDigits: 1 });
  if (u.download_mbps != null && u.upload_mbps != null) return `${f(u.download_mbps)}/${f(u.upload_mbps)} Mbit/s`;
  if (u.download_mbps != null) return `↓ ${f(u.download_mbps)} Mbit/s`;
  if (u.upload_mbps != null) return `↑ ${f(u.upload_mbps)} Mbit/s`;
  return null;
}

/** `Fibre · Fibra Uno · 198.51.100.25 · 1000/300 Mbit/s`: what is recorded, in that order. */
export function uplinkLine(u: UplinkWrite): string {
  return [uplinkKind(u), u.carrier, u.public_address, uplinkSpeed(u)].filter(Boolean).join(" · ");
}

/** A failover line is drawn lighter, a cellular one dashed. */
export const uplinkDashed = (u: Pick<UplinkWrite, "kind">) => u.kind === "cellular" || u.kind === "satellite" || u.kind === "wireless";

const ROLE_ORDER = { primary: 0, balanced: 1, failover: 2 } as const;
/** Primary first, then the balanced ones, failovers last. */
export const byUplinkRole = (a: Pick<UplinkWrite, "role">, b: Pick<UplinkWrite, "role">) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role];

/** What a line's own cloud reads in the drawings (#361): its kind (and its
 *  role unless primary) big, the carrier and the address small. */
export function uplinkCloud(u: UplinkWrite): { title: string; sub?: string; faint: boolean } {
  const sub = [u.carrier, u.public_address].filter(Boolean).join(" · ");
  return {
    title: u.role === "primary" ? uplinkKind(u) : `${uplinkKind(u)} · ${uplinkRole(u).toLowerCase()}`,
    sub: sub || undefined,
    faint: u.role === "failover",
  };
}

/** A router's Internet clouds in the drawings (#361): one per WAN port with
 *  a recorded line, primary first, then one for the WAN ports with none. */
export type WanCloud = { ports: OverviewPort[]; uplink: Uplink | null };
export function wanClouds(a: ApplianceOverview): WanCloud[] {
  const wans = a.kind === "router" ? a.ports.filter((p) => p.role === "wan") : [];
  const lined = wans.filter((p) => p.uplink).sort((x, y) => byUplinkRole(x.uplink!, y.uplink!));
  const bare = wans.filter((p) => !p.uplink);
  return [...lined.map((p) => ({ ports: [p], uplink: p.uplink! })), ...(bare.length ? [{ ports: bare, uplink: null }] : [])];
}
