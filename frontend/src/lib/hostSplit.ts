/**
 * The Hosts Split view (#260, by network since #524): what its navigator
 * lists and what a pick holds. Pure.
 *
 * A pick is `all`, a site of `buildHostTree` (`site:<id>`, `site:none` for
 * Unplaced — the same derived site the Tree view draws, so a host is never
 * placed differently), a network of a site (`net:<site>:<network>`) or a
 * site's hosts on no network (`nonet:<site>`).
 */
import type { HostOverview } from "@/api/schemas";
import type { TreeNode } from "@/lib/hostTree";
import { ipToInt } from "@/lib/subnet";

export const ALL_PICK = "all";
export const netPick = (siteId: string, networkId: string) => `net:${siteId}:${networkId}`;
export const noNetPick = (siteId: string) => `nonet:${siteId}`;

export type SitePickNode = Extract<TreeNode, { type: "site" }>;

/** A network as the navigator lists it: what the interfaces on it say. */
export interface SplitNetwork {
  id: string;
  subnet: string;
  vlan: number | null;
  description: string | null;
  siteId: string;
  /** Hosts with an interface on it, among the rows given. */
  hosts: number;
}

export type Pick =
  | { kind: "all" }
  | { kind: "site"; key: string }
  | { kind: "net"; siteId: string; networkId: string }
  | { kind: "nonet"; siteId: string };

export function parsePick(key: string): Pick {
  const [kind, site, rest] = key.split(":");
  if (kind === "net" && site && rest) return { kind: "net", siteId: site, networkId: rest };
  if (kind === "nonet" && site) return { kind: "nonet", siteId: site };
  if (kind === "site") return { kind: "site", key };
  // A pick of the Split before #524 (`cluster:<site>:…`, `role:<site>:…`,
  // in an old link) opens its site.
  if (site) return { kind: "site", key: `site:${site}` };
  return { kind: "all" };
}

/** The site id a pick key sits in (`null`: every site, or Unplaced). Every
 *  key carries it second: `site:<site>`, `net:<site>:…`, `nonet:<site>`. */
export function pickSite(key: string): string | null {
  if (key === ALL_PICK) return null;
  const site = key.split(":")[1];
  return !site || site === "none" ? null : site;
}

/** Every host under a tree node, in tree order (a node, then its guests). */
export function hostsUnder(node: TreeNode): HostOverview[] {
  const out: HostOverview[] = [];
  const walk = (n: TreeNode) => {
    if (n.type === "host") out.push(n.host);
    n.children.forEach(walk);
  };
  walk(node);
  return out;
}

/** On a network = an address there: a static IP or a DHCP lease. An
 *  interface with `addressing: none` on it (a hypervisor's bridge carrying
 *  the VLAN, a trunk) does not put the host on the network's list. */
const addressedOn = (i: HostOverview["interfaces"][number]) => !!i.ip || i.addressing !== "none";
export const onNetwork = (row: HostOverview, networkId: string) =>
  row.interfaces.some((i) => i.network?.id === networkId && addressedOn(i));
/** No interface on any network at all. */
export const onNoNetwork = (row: HostOverview) => !row.interfaces.some((i) => i.network);

/** Each site's networks that some row has an interface on, by address.
 *  A network is listed under its OWN site (a mesh range has none and is
 *  left out: it is reached from the Networks page). */
export function networksBySite(rows: HostOverview[]): Map<string, SplitNetwork[]> {
  const nets = new Map<string, SplitNetwork & { ids: Set<string> }>();
  for (const r of rows) {
    for (const i of r.interfaces) {
      const n = i.network;
      if (!n?.site_id || !addressedOn(i)) continue;
      let e = nets.get(n.id);
      if (!e) {
        e = { id: n.id, subnet: n.subnet, vlan: n.vlan ?? null, description: n.description ?? null, siteId: n.site_id, hosts: 0, ids: new Set() };
        nets.set(n.id, e);
      }
      e.ids.add(r.id);
    }
  }
  const out = new Map<string, SplitNetwork[]>();
  for (const { ids, ...n } of nets.values()) {
    const list = out.get(n.siteId) ?? [];
    list.push({ ...n, hosts: ids.size });
    out.set(n.siteId, list);
  }
  const base = (s: string) => ipToInt(s.split("/")[0]);
  for (const list of out.values()) list.sort((a, b) => base(a.subnet) - base(b.subnet));
  return out;
}
