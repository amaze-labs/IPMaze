import { useMemo, useState } from "react";

import type { NetworkAddress } from "@/api/schemas";
import { ipInCidr } from "@/lib/ip";
import { blockCount, blockIndexOf } from "@/lib/ipSearch";

/** The /24 block `ip` falls in, or null when it is outside the subnet (or
 *  the subnet has no blocks: IPv6). */
export function blockOfIp(ip: string | null, subnet: string): number | null {
  if (!ip || blockCount(subnet) === 0 || !ipInCidr(ip, subnet)) return null;
  return blockIndexOf(ip, subnet);
}

/** The first /24 holding an address someone owns (network / broadcast don't
 *  count), or null when there is none. */
export function firstUsedBlock(addresses: NetworkAddress[], subnet: string): number | null {
  let first: number | null = null;
  for (const a of addresses) {
    if (a.kind === "reserved") continue;
    const b = blockOfIp(a.ip, subnet);
    if (b !== null && (first === null || b < first)) first = b;
  }
  return first;
}

/**
 * The /24 block the address map and table draw, shared by the network and
 * mesh panes (#357): the highlighted address's block (search hit, deep link)
 * when there is one, else the one the user picked, else the first block in
 * use — a /16 whose addresses sit in .114 opens there, not on an empty .0.
 * Clamped, since a prefix edit on the same network can leave the pick past
 * the last block.
 */
export function useAddressBlock(subnet: string, addresses: NetworkAddress[], highlightIp: string | null) {
  const [block, setBlock] = useState<number | null>(() => blockOfIp(highlightIp, subnet));

  // A highlight in another block switches the block first. Adjusted during
  // render, React's pattern for state derived from a prop.
  const [prevHighlight, setPrevHighlight] = useState(highlightIp);
  if (prevHighlight !== highlightIp) {
    setPrevHighlight(highlightIp);
    const b = blockOfIp(highlightIp, subnet);
    if (b !== null && b !== block) setBlock(b);
  }

  const first = useMemo(() => firstUsedBlock(addresses, subnet), [addresses, subnet]);
  const shown = Math.min(block ?? first ?? 0, Math.max(0, blockCount(subnet) - 1));
  return [shown, setBlock] as const;
}
