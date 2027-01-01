/**
 * The ONE text match of the app: the search fields of the pages and the global
 * search find the same things, in any case, an address or a MAC in any
 * notation. Twin of `_Search.rank` in `backend/routers/search.py` (#752).
 * Pure: no React, no I/O.
 */
import { looksLikeIp } from "@/lib/ip";
import { parsePublicAddress } from "@/lib/publicAddresses";

export const EQUAL = 0;
export const STARTS = 1;
export const CONTAINS = 2;

export interface Asked {
  /** Lowercase, trimmed; "" matches everything. */
  text: string;
  /** The whole address, or the whole MAC, that was typed, as the API writes it. */
  address?: string;
  mac?: string;
}

/** A whole MAC, whatever the separators (`AA:BB:…`, `aa-bb-…`, Cisco
 *  `aabb.ccdd.eeff`, spaced), as the API writes it. */
function typedMac(text: string): string | undefined {
  const bare = text.replace(/[:\-.\s]/g, "");
  // Tested as typed: in capitals, the ligature "ﬀ" is two Fs.
  return /^[0-9A-Fa-f]{12}$/.test(bare) ? bare.toUpperCase().match(/../g)!.join(":") : undefined;
}

export function askedFor(query: string): Asked {
  const typed = query.trim();
  // Leading zeros (`010.20.0.001`) are fine to look for, not to record.
  const plain = typed.includes(":") ? typed : typed.replace(/\b0+(?=\d)/g, "");
  const address = looksLikeIp(typed) ? parsePublicAddress(plain)?.[0] : undefined;
  return {
    text: typed.toLowerCase(),
    // Not an IPv4 written as an IPv6 (`::ffff:c000:201`), as in the API's search.
    address: address && /^::ffff:[^:]+:[^:]+$/.test(address) ? undefined : address,
    mac: typedMac(typed),
  };
}

export type Texts = (string | null | undefined)[];

/** How well a record matches, null = it doesn't. `says` is what identifies it
 *  (a name, an address, a MAC); a match in what is said `about` it (a
 *  description, a label, its site) is never better than CONTAINS. */
export function rankOf(asked: Asked, says: Texts, about: Texts = []): number | null {
  if (!asked.text) return EQUAL;
  let best: number | null = null;
  for (const value of says) {
    if (!value) continue;
    const lower = value.toLowerCase();
    if (lower === asked.text || value === asked.address || value === asked.mac) return EQUAL;
    if (best === STARTS) continue;
    const at = lower.indexOf(asked.text);
    if (at >= 0) best = at ? CONTAINS : STARTS;
  }
  return best ?? (about.some((value) => value?.toLowerCase().includes(asked.text)) ? CONTAINS : null);
}
