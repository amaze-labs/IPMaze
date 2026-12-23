import i18n, { locale } from "@/i18n";
import type { ApplianceOverview, HostOverview, OverviewPort, SiteUplink, Uplink, UplinkInput, UplinkWrite } from "@/api/schemas";
import { portTag } from "@/lib/ports";
import { publicAddressesText } from "@/lib/publicAddresses";

/** An Internet line as a form holds it (`UplinkFields`): text as typed,
 *  `recorded` off = no line. */
export interface UplinkDraft {
  recorded: boolean;
  kind: UplinkWrite["kind"];
  role: UplinkWrite["role"];
  carrier: string;
  addresses: string[];
  /** The ones it had when the form opened. */
  had: string[];
  down: string;
  up: string;
}

const text = (v: number | null) => (v == null ? "" : String(v));

export const uplinkDraft = (u: UplinkWrite | null | undefined): UplinkDraft => ({
  recorded: !!u,
  kind: u?.kind ?? "fiber",
  role: u?.role ?? "primary",
  carrier: u?.carrier ?? "",
  addresses: u?.public_addresses ?? [],
  had: u?.public_addresses ?? [],
  down: text(u?.download_mbps ?? null),
  up: text(u?.upload_mbps ?? null),
});

const mbps = (v: string) => {
  const n = parseFloat(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** The addresses go only when the list was changed: a write replaces the set,
 *  and one recorded meanwhile would be deleted. */
export const uplinkWrite = (d: UplinkDraft): UplinkInput => ({
  kind: d.kind,
  role: d.role,
  carrier: d.carrier.trim() || null,
  ...(d.addresses.join() !== d.had.join() && { public_addresses: d.addresses }),
  download_mbps: mbps(d.down),
  upload_mbps: mbps(d.up),
});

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
  return [uplinkKind(u), u.carrier, publicAddressesText(u.public_addresses), uplinkSpeed(u)].filter(Boolean).join(" · ");
}

/** Where a line lands: `gw-home · WAN 1`, `fw-edge · wan0`. */
export function uplinkWhere(u: SiteUplink): string {
  const end =
    u.port_number === null
      ? u.interface_label
      : portTag({ number: u.port_number, label: u.port_label, printed_number: u.printed_number, media: u.port_media, unnumbered_index: u.unnumbered_index }, "WAN ");
  return [u.appliance_name ?? u.hostname, end].filter(Boolean).join(" · ");
}

/** A line among others, in a few words: its carrier, else where it lands. */
export const uplinkName = (u: SiteUplink) => u.carrier ?? uplinkWhere(u);

/** A failover line is drawn lighter, a cellular one dashed. */
export const uplinkDashed = (u: Pick<UplinkWrite, "kind">) => u.kind === "cellular" || u.kind === "satellite" || u.kind === "wireless";

const ROLE_ORDER = { primary: 0, balanced: 1, failover: 2 } as const;
/** Primary first, then the balanced ones, failovers last. */
export const byUplinkRole = (a: Pick<UplinkWrite, "role">, b: Pick<UplinkWrite, "role">) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role];

/** The routers that share a line recorded on `host`'s interface (#597): the
 *  other router hosts of its cluster with an interface on the same network.
 *  Derived, as the site overview does (`shared_with`), never stored. */
export function uplinkSharers(host: HostOverview, networkId: string | null | undefined, hosts: Iterable<HostOverview>): HostOverview[] {
  if (!networkId || !host.cluster) return [];
  return [...hosts]
    .filter((h) => h.id !== host.id && h.role === "router" && h.cluster?.id === host.cluster!.id && h.interfaces.some((i) => i.network?.id === networkId))
    .sort((a, b) => a.hostname.localeCompare(b.hostname));
}

/** The lines of a router host's page: its own, then the ones a peer of its
 *  cluster holds for both. `PublicAddressesSection` rows, like the site overview's. */
export function hostUplinks(host: HostOverview, hosts: Iterable<HostOverview>): SiteUplink[] {
  const all = [...hosts];
  const rowsOf = (h: HostOverview) =>
    h.interfaces
      .filter((i) => i.uplink)
      .map((i) => ({
        ...i.uplink!,
        appliance_id: null,
        appliance_name: null,
        port_id: null,
        port_number: null,
        port_label: null,
        port_media: null,
        host_id: h.id,
        hostname: h.hostname,
        interface_id: i.id,
        interface_label: i.label,
        shared_with: uplinkSharers(h, i.network?.id, all).map((p) => ({ host_id: p.id, hostname: p.hostname })),
        reported: null,
      }));
  const peers = host.role === "router" ? all.filter((h) => h.id !== host.id && h.role === "router") : [];
  return [
    ...rowsOf(host).sort(byUplinkRole),
    ...peers.flatMap(rowsOf).filter((u) => u.shared_with.some((p) => p.host_id === host.id)).sort(byUplinkRole),
  ];
}

/** What a line's own cloud reads in the drawings (#361): its kind (and its
 *  role unless primary) big, the carrier and the address small. */
export function uplinkCloud(u: UplinkWrite): { title: string; sub?: string; faint: boolean } {
  const sub = [u.carrier, publicAddressesText(u.public_addresses)].filter(Boolean).join(" · ");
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
