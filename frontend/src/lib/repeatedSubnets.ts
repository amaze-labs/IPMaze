import type { Network } from "@/api/schemas";

type Repeat = "here" | "elsewhere";
const repeats = new WeakMap<Network[], Map<string, Repeat>>();

/** The networks whose subnet the workspace has more than once (#724), by id:
 *  `here` = twice at its own site (two virtual networks), `elsewhere` = only
 *  at other ones. A bare subnet doesn't say which of them is meant. Kept per
 *  list, so every row of a page may ask. */
export function repeatedSubnets(networks: Network[]): Map<string, Repeat> {
  let out = repeats.get(networks);
  if (!out) {
    const bySubnet = new Map<string, Network[]>();
    for (const n of networks) bySubnet.set(n.subnet, [...(bySubnet.get(n.subnet) ?? []), n]);
    out = new Map();
    for (const same of bySubnet.values()) {
      if (same.length < 2) continue;
      for (const n of same) out.set(n.id, same.some((o) => o !== n && o.site_id === n.site_id) ? "here" : "elsewhere");
    }
    repeats.set(networks, out);
  }
  return out;
}
