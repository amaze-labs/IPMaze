import type { Network } from "@/api/schemas";
import { ipToInt, parseSubnet } from "@/lib/subnet";

export { looksLikeIp } from "@/lib/ip";

/** The networks whose subnet contains `ip`, narrowest first: one per place (a
 *  virtual network, else a site), where on nesting the longest prefix wins.
 *  The same private address may be at several of them (#724). IPv4 only:
 *  `ipToInt` returns NaN (it never throws) on anything else, and
 *  `parseSubnet` returns null for IPv6 subnets, so those are skipped. */
export function findOwningNetworks(ip: string, networks: Network[]): Network[] {
  const n = ipToInt(ip);
  if (Number.isNaN(n)) return [];
  const best = new Map<string, { net: Network; prefix: number }>();
  for (const net of networks) {
    const p = parseSubnet(net.subnet);
    if (!p || n < p.startInt || n > p.endInt) continue;
    const place = net.cloud_network_id ?? net.site_id ?? net.id;
    if (p.prefix > (best.get(place)?.prefix ?? -1)) best.set(place, { net, prefix: p.prefix });
  }
  return [...best.values()].sort((a, b) => b.prefix - a.prefix).map((x) => x.net);
}

const BLOCK = 256;

/** Number of /24 blocks in `subnet`: 1 for a /24 or smaller, 0 when unparseable (IPv6). */
export function blockCount(subnet: string): number {
  const p = parseSubnet(subnet);
  if (!p) return 0;
  return Math.max(1, Math.ceil(p.totalIps / BLOCK));
}

const clampBlock = (i: number, count: number) => Math.min(Math.max(0, i), Math.max(0, count - 1));

/** Index of the /24 block of `subnet` that `ip` falls in, clamped to
 *  `[0, blockCount - 1]` (0 when either is unparseable). An address outside
 *  the subnet therefore lands on its first or last block: callers that need
 *  "outside" check containment themselves. */
export function blockIndexOf(ip: string, subnet: string): number {
  const p = parseSubnet(subnet);
  if (!p) return 0;
  const n = ipToInt(ip);
  if (Number.isNaN(n)) return 0;
  return clampBlock(Math.floor((n - p.startInt) / BLOCK), blockCount(subnet));
}

/** Integer range of block `index` (clamped to the subnet's blocks), clipped
 *  to the subnet (empty range when unparseable). */
export function blockRange(subnet: string, index: number): { startInt: number; endInt: number } {
  const p = parseSubnet(subnet);
  if (!p) return { startInt: 0, endInt: -1 };
  const startInt = p.startInt + clampBlock(index, blockCount(subnet)) * BLOCK;
  return { startInt, endInt: Math.min(startInt + BLOCK - 1, p.endInt) };
}
