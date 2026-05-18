/**
 * IP / CIDR helpers used by the VIP and Interface form modals to filter the
 * "Network" selector down to the networks whose subnet actually contains the
 * IP the user is typing.
 *
 * Pure utility functions — no I/O, no React, no network calls. All helpers
 * return safe defaults (`false` / `null`) on any parse error so the UI
 * gracefully falls back to "show every network" instead of throwing.
 */

/**
 * Returns true if `ip` (IPv4 or IPv6 string) is contained in `cidr`
 * (e.g. `"10.0.0.0/24"` or `"2001:db8::/32"`). Returns false on any parse
 * error — the caller decides UX, this never throws.
 */
export function ipInCidr(ip: string, cidr: string): boolean {
  try {
    const [netStr, prefixStr] = cidr.split("/");
    const prefix = Number(prefixStr);
    if (!Number.isFinite(prefix)) return false;

    // IPv4 path
    if (ip.includes(".") && netStr.includes(".")) {
      const ipInt = ipv4ToInt(ip);
      const netInt = ipv4ToInt(netStr);
      if (ipInt === null || netInt === null) return false;
      if (prefix < 0 || prefix > 32) return false;
      const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
      return (ipInt & mask) === (netInt & mask);
    }

    // IPv6 path
    if (ip.includes(":") && netStr.includes(":")) {
      const ipBig = ipv6ToBigInt(ip);
      const netBig = ipv6ToBigInt(netStr);
      if (ipBig === null || netBig === null) return false;
      if (prefix < 0 || prefix > 128) return false;
      const mask =
        prefix === 0 ? 0n : ((1n << 128n) - 1n) << BigInt(128 - prefix);
      return (ipBig & mask) === (netBig & mask);
    }

    return false;
  } catch {
    return false;
  }
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let out = 0;
  for (const p of parts) {
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    out = (out << 8) | n;
  }
  // Coerce to unsigned 32-bit so bitwise ops produce a positive result.
  return out >>> 0;
}

function ipv6ToBigInt(ip: string): bigint | null {
  // Expand "::" notation.
  const dbl = ip.split("::");
  if (dbl.length > 2) return null;
  let parts: string[];
  if (dbl.length === 2) {
    const head = dbl[0] === "" ? [] : dbl[0].split(":");
    const tail = dbl[1] === "" ? [] : dbl[1].split(":");
    const missing = 8 - head.length - tail.length;
    if (missing < 0) return null;
    parts = [...head, ...Array(missing).fill("0"), ...tail];
  } else {
    parts = ip.split(":");
    if (parts.length !== 8) return null;
  }
  let out = 0n;
  for (const seg of parts) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(seg)) return null;
    out = (out << 16n) | BigInt(parseInt(seg, 16));
  }
  return out;
}

/**
 * Cheap syntactic gate used by callers to decide whether to apply IP-based
 * filtering at all. Returns true for any plausibly-shaped IPv4 or IPv6
 * literal — strict-form validation lives in `ipInCidr`, which is the only
 * thing the filtering UX depends on.
 */
export function looksLikeIp(s: string): boolean {
  // IPv4: four dot-separated non-empty digit groups.
  const v4 =
    /^[0-9.]+$/.test(s) &&
    s.split(".").length === 4 &&
    s.split(".").every((p) => p.length > 0);
  // IPv6: contains at least one colon and only hex / colon characters.
  const v6 = /^[0-9a-fA-F:]+$/.test(s) && s.includes(":");
  return v4 || v6;
}
