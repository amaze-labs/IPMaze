/**
 * The global search over lists the browser holds (#752): a small workspace's,
 * or the offline copy's. A larger one is searched by the API, `GET
 * /api/search` (`backend/routers/search.py`), whose answer this one repeats:
 * the same rows, in the same order, with the same facts for their second line.
 * `scripts/search-cases.json` holds both to it, so a rule changed here is
 * changed there. Pure: no React, no I/O, no translated text.
 */
import type {
  ApplianceOverview,
  Cluster,
  HostOverview,
  InLineOverview,
  Label,
  Network,
  Overlay,
  SearchAnswer,
  SearchHit,
  Site,
  SiteOverview,
  Vip,
  Wifi,
} from "@/api/schemas";
import { applianceAddresses, applianceSearchFields, hostSearchFields, inLineSearchFields, type SearchFields } from "@/lib/inventorySearch";
import { ipInCidr } from "@/lib/ip";
import { addressContains } from "@/lib/publicAddresses";
import { repeatedSubnets } from "@/lib/repeatedSubnets";
import { findPublicAddress, findSitesForIp } from "@/lib/siteSearch";
import { type Asked, askedFor, CONTAINS, EQUAL, rankOf } from "@/lib/textMatch";

/** Rows per kind, the API's own default. */
export const SEARCH_LIMIT = 8;

/** Up to this many hosts and appliances the palette takes the lists and
 *  searches them here, at every key; above it asks the API. */
export const SEARCH_IN_BROWSER_MAX = 1000;

export interface SearchLists {
  sites: Site[];
  sitesOverview: SiteOverview[];
  networks: Network[];
  overlays: Overlay[];
  hosts: HostOverview[];
  appliances: ApplianceOverview[];
  vips: Vip[];
  clusters: Cluster[];
  wifis: Wifi[];
  labels: Label[];
  inLine: InLineOverview[];
}

type Kind = SearchHit["kind"];
type Found = [kind: Kind, id: string, site: string | undefined];

/** By code point, as the databases compare: UTF-16 puts an emoji before some
 *  letters. */
function compare(a: string, b: string): number {
  const end = Math.min(a.length, b.length);
  for (let i = 0; i < end; i++) {
    if (a.charCodeAt(i) !== b.charCodeAt(i)) return a.codePointAt(i)! - b.codePointAt(i)!;
  }
  return a.length - b.length;
}

/** The first rows of a kind: by how they match, then name, then id. */
export function first<T extends { id: string }>(rows: T[], name: (row: T) => string, rank: (row: T) => number | null, limit = SEARCH_LIMIT): T[] {
  return rows
    .flatMap((row) => {
      const r = rank(row);
      return r === null ? [] : [{ row, r, name: name(row).toLowerCase() }];
    })
    .sort((a, b) => a.r - b.r || compare(a.name, b.name) || compare(a.row.id, b.row.id))
    .slice(0, limit)
    .map((x) => x.row);
}

/** The address to show: the one that matches best, else the first. */
function shownAddress(asked: Asked, addresses: (string | null | undefined)[], orFirst = true): string | undefined {
  const known = addresses.filter((a): a is string => !!a);
  let best: { rank: number; address: string } | undefined;
  for (const address of asked.text ? known : []) {
    const rank = rankOf(asked, [address]);
    if (rank !== null && (!best || rank < best.rank)) best = { rank, address };
  }
  return best?.address ?? (orFirst ? known[0] : undefined);
}

/** `applianceKinds`, `inLineKinds`: the kinds the text names in the user's language. */
export function searchLists(
  query: string,
  lists: SearchLists,
  applianceKinds: string[] = [],
  inLineKinds: string[] = [],
  limit = SEARCH_LIMIT,
): SearchAnswer {
  const asked = askedFor(query);
  const { address, mac } = asked;
  const rank = (f: SearchFields) => rankOf(asked, f.says, f.about);
  const { networks, vips } = lists;
  const siteName = new Map(lists.sites.map((s) => [s.id, s.name]));
  const overviewOf = new Map(lists.sitesOverview.map((o) => [o.site_id, o]));
  const cloudName = new Map(lists.appliances.filter((a) => a.kind === "vnet").map((a) => [a.id, a.name]));
  const repeated = repeatedSubnets(networks);

  // A public address a machine has opens that machine. A subnet around it says
  // less than the machine whose own IP it is.
  const pub = address ? findPublicAddress(address, lists.sitesOverview) : null;
  const holder = pub?.row?.holder;
  let machine: Found | null = null;
  if (address && pub?.row && holder) {
    const own = () => vips.some((v) => v.ip === address) || lists.hosts.some((h) => h.interfaces.some((i) => i.ip === address));
    if (addressContains(address, pub.row.address) || !own()) {
      const site = siteName.get(holder.site_id ?? pub.siteId);
      machine =
        holder.kind === "vip"
          ? ["vip", holder.id, site]
          : holder.kind === "interface"
            ? ["host", holder.host_id!, site]
            : ["appliance", holder.appliance_id!, site];
    }
  }
  const has = (kind: Kind, id: string) => machine?.[0] === kind && machine[1] === id;
  const asMachine = { found: "machine" as const, address, site: machine?.[2] };

  // The sites the address is at, by a network first; with a machine to open,
  // the site is not a hit for its public address.
  const around = address ? networks.filter((n) => ipInCidr(address, n.subnet)).sort((a, b) => compare(a.id, b.id)) : [];
  const owners = new Map(
    (address ? findSitesForIp(address, lists.sites, around, lists.sitesOverview) : [])
      .filter((o) => !(o.public && machine))
      .map((o) => [o.site.id, o]),
  );
  // Also by an address recorded there that nobody has (#610); one a machine
  // has is found as that machine.
  const freeAt = (s: Site) => {
    let best: { rank: number; address: string } | undefined;
    for (const r of overviewOf.get(s.id)?.public_addresses ?? []) {
      const rank = r.id && !r.holder ? rankOf(asked, [r.address]) : null;
      if (rank !== null && (!best || rank < best.rank)) best = { rank, address: r.address };
    }
    return best;
  };
  const mainOf = (s: Site) => overviewOf.get(s.id)?.main_public_address;
  const siteItself = (s: Site) => rankOf(asked, [s.name, mainOf(s)], [s.description]);
  const siteRank = (s: Site) => {
    if (owners.has(s.id)) return EQUAL;
    const ranks = [siteItself(s), freeAt(s)?.rank ?? null].filter((r) => r !== null);
    return ranks.length ? Math.min(...ranks) : null;
  };
  const siteHit = (s: Site): SearchHit => {
    const hit = { kind: "site" as const, id: s.id, name: s.name, emoji: s.icon_emoji || undefined };
    const owner = owners.get(s.id);
    if (owner?.networks) {
      const subnets = owner.networks.map((n) => ({
        subnet: n.subnet,
        cloud_network: repeated.get(n.id) === "here" && n.cloud_network_id ? cloudName.get(n.cloud_network_id) : undefined,
      }));
      return { ...hit, found: "network", address, subnets };
    }
    if (owner?.public) {
      const row = owner.public.row;
      const line = row && overviewOf.get(s.id)?.uplinks.find((u) => u.id === row.listed_uplink_id);
      if (line) return { ...hit, found: "line", address, line: { carrier: line.carrier ?? undefined, kind: line.kind } };
      return { ...hit, found: row ? "free" : "reported", address };
    }
    const shown = siteItself(s) !== null ? mainOf(s) : freeAt(s)?.address;
    return shown ? { ...hit, address: shown } : { ...hit, description: s.description || undefined };
  };

  const placeOf = (n: Network): SearchHit["place"] => {
    if (!repeated.has(n.id)) return undefined;
    if (n.kind === "mesh") return { mesh: true, overlay: lists.overlays.find((o) => o.network_id === n.id)?.name };
    const site = n.site_id ? siteName.get(n.site_id) : undefined;
    const cloud_network = n.cloud_network_id ? cloudName.get(n.cloud_network_id) : undefined;
    return site || cloud_network ? { site, cloud_network } : undefined;
  };
  const holds = new Set(around.map((n) => n.id));

  const siteOf = (x: { site_id?: string | null }) => (x.site_id ? siteName.get(x.site_id) : undefined);
  const named = (kind: "cluster" | "label", rows: (Cluster | Label)[]): SearchHit[] =>
    first(rows, (x) => x.name, (x) => rankOf(asked, [x.name], [x.description]), limit).map((x) => ({
      kind,
      id: x.id,
      name: x.name,
      description: x.description || undefined,
    }));

  const hits: SearchHit[] = [
    ...first(lists.sites, (s) => s.name, siteRank, limit).map(siteHit),

    ...first(
      networks,
      (n) => n.subnet,
      (n) => (holds.has(n.id) ? EQUAL : rankOf(asked, [n.subnet, n.gateway, n.vlan == null ? null : String(n.vlan)])),
      limit,
    ).map(
      (n): SearchHit => ({
        kind: "network",
        id: n.id,
        name: n.subnet,
        vlan: n.vlan ?? undefined,
        place: placeOf(n),
        ...(holds.has(n.id) ? { found: "network", address } : { gateway: n.gateway || undefined }),
      }),
    ),

    ...first(
      lists.hosts,
      (h) => h.hostname,
      (h) =>
        has("host", h.id)
          ? EQUAL
          : rank(hostSearchFields(h, siteOf(h))),
      limit,
    ).map((h): SearchHit => {
      const hit = { kind: "host" as const, id: h.id, name: h.hostname, type: h.kind };
      if (has("host", h.id)) return { ...hit, ...asMachine };
      const nic = mac ? h.interfaces.find((i) => i.mac === mac) : undefined;
      if (nic) return { ...hit, mac, interface: nic.label };
      const shown = shownAddress(asked, h.interfaces.map((i) => i.ip), !h.description);
      return shown ? { ...hit, address: shown } : { ...hit, description: h.description || undefined };
    }),

    ...first(
      lists.appliances,
      (a) => a.name,
      (a) =>
        has("appliance", a.id)
          ? EQUAL
          : (rank(applianceSearchFields(a, siteOf(a))) ?? (applianceKinds.includes(a.kind) ? CONTAINS : null)),
      limit,
    ).map((a): SearchHit => {
      const hit = { kind: "appliance" as const, id: a.id, name: a.name, type: a.kind };
      if (has("appliance", a.id)) return { ...hit, ...asMachine };
      const shown = shownAddress(asked, applianceAddresses(a));
      return shown ? { ...hit, address: shown } : { ...hit, model: a.model || undefined };
    }),

    ...first(
      vips,
      (v) => v.hostname,
      (v) => (has("vip", v.id) ? EQUAL : rankOf(asked, [v.hostname, v.ip], [v.description])),
      limit,
    ).map((v): SearchHit => ({ kind: "vip", id: v.id, name: v.hostname, ...(has("vip", v.id) ? asMachine : { address: v.ip }) })),

    ...named("cluster", lists.clusters),

    ...first(
      lists.wifis,
      (w) => w.ssid,
      (w) => rankOf(asked, [w.ssid], [w.description, w.security, w.band]),
      limit,
    ).map(
      (w): SearchHit => ({
        kind: "wifi",
        id: w.id,
        name: w.ssid,
        security: w.security || undefined,
        band: w.band || undefined,
        description: w.security || w.band ? undefined : w.description || undefined,
      }),
    ),

    ...named("label", lists.labels),
    ...first(
      lists.inLine,
      (d) => d.name,
      (d) => rank(inLineSearchFields(d, siteOf(d))) ?? (inLineKinds.includes(d.kind) ? CONTAINS : null),
      limit,
    ).map(
      (d): SearchHit => ({
        kind: "in-line-device",
        id: d.id,
        name: d.name,
        type: d.kind,
        model: d.model || undefined,
        site: d.model ? undefined : siteOf(d),
      }),
    ),
  ];
  return { address, hits };
}
