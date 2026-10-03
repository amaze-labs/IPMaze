/**
 * Address forms the global search compares hosts by (#206): a MAC in any
 * notation, an IPv4 in canonical form. Pure: no React, no I/O.
 */
import { looksLikeIp } from "@/lib/ip";
import { intToIp, ipToInt } from "@/lib/subnet";

/** A MAC reduced to 12 lowercase hex digits, whatever the separators
 *  (`AA:BB:…`, `aa-bb-…`, Cisco `aabb.ccdd.eeff`, spaced) — null when the
 *  input is not exactly 12 hex digits once they are stripped. */
export function normalizeMac(s: string): string | null {
  const bare = s.replace(/[:\-.\s]/g, "").toLowerCase();
  return /^[0-9a-f]{12}$/.test(bare) ? bare : null;
}

/** The canonical dotted form of an IPv4 (`010.1.1.001` → `10.1.1.1`), or
 *  null. `ipToInt` returns NaN on garbage (it never throws) and is IPv4-only,
 *  so an IPv6 literal that passes `looksLikeIp` also ends up null here. */
export function canonicalIp(s: string): string | null {
  const t = s.trim();
  if (!looksLikeIp(t)) return null;
  const n = ipToInt(t);
  return Number.isNaN(n) ? null : intToIp(n);
}
