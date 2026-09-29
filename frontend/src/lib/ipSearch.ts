import type { Network } from "@/api/schemas";
import { ipToInt, parseSubnet } from "@/lib/subnet";

export { looksLikeIp } from "@/lib/ip";

/** The network whose subnet contains `ip`; on nesting the longest prefix wins.
 *  IPv4 only: `ipToInt` returns NaN (it never throws) on anything else, and
 *  `parseSubnet` returns null for IPv6 subnets, so those are skipped. */
export function findOwningNetwork(ip: string, networks: Network[]): Network | null {
  const n = ipToInt(ip);
  if (Number.isNaN(n)) return null;
  let best: Network | null = null;
  let bestPrefix = -1;
  for (const net of networks) {
    const p = parseSubnet(net.subnet);
    if (!p) continue;
    if (n >= p.startInt && n <= p.endInt && p.prefix > bestPrefix) {
      best = net;
      bestPrefix = p.prefix;
    }
  }
  return best;
}

const BLOCK = 256;

/** Number of /24 blocks in `subnet`: 1 for a /24 or smaller, 0 when unparseable (IPv6). */
export function blockCount(subnet: string): number {
  const p = parseSubnet(subnet);
  if (!p) return 0;
  return Math.max(1, Math.ceil(p.totalIps / BLOCK));
}

/** Index of the /24 block of `subnet` that `ip` falls in (0 when either is unparseable). */
export function blockIndexOf(ip: string, subnet: string): number {
  const p = parseSubnet(subnet);
  if (!p) return 0;
  const n = ipToInt(ip);
  if (Number.isNaN(n)) return 0;
  return Math.floor((n - p.startInt) / BLOCK);
}

/** Integer range of block `index`, clipped to the subnet (empty range when unparseable). */
export function blockRange(subnet: string, index: number): { startInt: number; endInt: number } {
  const p = parseSubnet(subnet);
  if (!p) return { startInt: 0, endInt: -1 };
  const startInt = p.startInt + index * BLOCK;
  return { startInt, endInt: Math.min(startInt + BLOCK - 1, p.endInt) };
}
