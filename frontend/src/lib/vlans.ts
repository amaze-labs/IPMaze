import type { Network } from "@/api/schemas";

/** The VLANs a port carries (#632), as the API keeps them: ids and ranges in
 *  order, neighbours joined ("20,30,60-65"). Twin of `backend/vlan_ranges.py`. */

export const VLAN_MAX = 4094;
export const ALL_VLANS = `1-${VLAN_MAX}`;

const inRange = (n: number) => n >= 1 && n <= VLAN_MAX;

/** The ids of a text, empty for a blank one; null when it isn't a list of VLANs. */
export function parseVlans(text: string): Set<number> | null {
  const ids = new Set<number>();
  if (!text.trim()) return ids;
  for (const item of text.split(",")) {
    const found = /^ *(\d{1,4})(?: *- *(\d{1,4}))? *$/.exec(item);
    if (!found) return null;
    const first = Number(found[1]);
    const last = Number(found[2] ?? first);
    if (!inRange(first) || !inRange(last) || first > last) return null;
    for (let n = first; n <= last; n++) ids.add(n);
  }
  return ids;
}

function runs(ids: Iterable<number>): [number, number][] {
  const out: [number, number][] = [];
  for (const n of [...ids].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out;
}

/** The one way a set is written; "" for none. */
export const vlanText = (ids: Iterable<number>): string =>
  runs(ids)
    .map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`))
    .join(",");

export function withVlans(text: string, more: string): string {
  return vlanText([...(parseVlans(text) ?? []), ...(parseVlans(more) ?? [])]);
}

export function withoutVlans(text: string, less: string): string {
  const off = parseVlans(less) ?? new Set();
  return vlanText([...(parseVlans(text) ?? [])].filter((n) => !off.has(n)));
}

/** Each VLAN's name, by id. */
export type VlanNames = ReadonlyMap<number, string>;
export const NO_VLAN_NAMES: VlanNames = new Map();

const NAME_MAX = 24;
const cut = (s: string) => (s.length > NAME_MAX ? `${s.slice(0, NAME_MAX - 1).trimEnd()}…` : s);

/** What the VLANs of a site are called: by their networks there, the one
 *  place an id gets a name. Two networks on one VLAN give it both. */
export function siteVlans(networks: Network[], siteId: string | null | undefined): VlanNames {
  const names = new Map<number, string[]>();
  for (const n of networks) {
    if (!siteId || n.site_id !== siteId || n.vlan == null) continue;
    names.set(n.vlan, [...(names.get(n.vlan) ?? []), n.description?.trim() || n.subnet]);
  }
  return new Map([...names].sort(([a], [b]) => a - b).map(([id, all]) => [id, cut(all.join(" / "))]));
}

/** One chip of a list: an id with its name, or a range. */
export interface VlanItem {
  /** What it stands for, as text: "20", "60-65". */
  vlans: string;
  name?: string;
}

/** A list as it is shown. The API joins neighbours; the ones that all have a
 *  name are shown one by one, or "20-22" would hide three networks. */
export function vlanItems(text: string | null | undefined, names: VlanNames): VlanItem[] {
  return runs(parseVlans(text ?? "") ?? []).flatMap(([a, b]) => {
    const ids = b - a < names.size ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [];
    return ids.length > 0 && ids.every((n) => names.has(n))
      ? ids.map((n) => ({ vlans: `${n}`, name: names.get(n) }))
      : [{ vlans: a === b ? `${a}` : `${a}-${b}` }];
  });
}

export const vlanItemText = (item: VlanItem): string => [item.vlans, item.name].filter(Boolean).join(" ");

type PortVlans = { media?: string | null; untagged_vlan?: number | null; tagged_vlans?: string | null };

export const hasVlans = (p: PortVlans): boolean => p.untagged_vlan != null || !!p.tagged_vlans;

/** What a form holds: the texts as typed, `typed` being what is still in the
 *  tagged field and `bad` that it was refused. */
export interface VlanDraft {
  untagged: string;
  tagged: string;
  typed: string;
  bad: boolean;
}

export const vlanDraft = (p?: PortVlans | null): VlanDraft => ({
  untagged: p?.untagged_vlan?.toString() ?? "",
  tagged: p?.tagged_vlans ?? "",
  typed: "",
  bad: false,
});

/** An untagged VLAN as typed: null for none, undefined when it isn't one. */
export function untaggedVlan(text: string): number | null | undefined {
  if (!text.trim()) return null;
  const n = /^\d{1,4}$/.test(text.trim()) ? Number(text.trim()) : 0;
  return inRange(n) ? n : undefined;
}

/** What to save, with what is still typed; null when some of it is wrong. */
export function vlanWrite(d: VlanDraft): { untagged_vlan: number | null; tagged_vlans: string | null } | null {
  const untagged = untaggedVlan(d.untagged);
  if (untagged === undefined || parseVlans(d.typed) === null) return null;
  return { untagged_vlan: untagged, tagged_vlans: withVlans(d.tagged, d.typed) || null };
}
