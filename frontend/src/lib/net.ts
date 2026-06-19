/**
 * Pure IPv4 / CIDR helpers shared across the form modals.
 *
 * These validators are intentionally STRICTER than the loose regexes in
 * `@/api/schemas` (which only catch obvious typos because the backend is the
 * authoritative validator). Here we need real arithmetic — deriving a gateway
 * or a DHCP range from a subnet — so octets must be in 0-255 and the prefix in
 * 0-32. No new dependencies: plain TypeScript only.
 */

const STRICT_IPV4 =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

export function isValidIPv4(value: string): boolean {
  return STRICT_IPV4.test(value.trim());
}

function ipToInt(ip: string): number | null {
  if (!isValidIPv4(ip)) return null;
  const [a, b, c, d] = ip.trim().split(".").map(Number);
  // `>>> 0` keeps the result an unsigned 32-bit integer.
  return ((a << 24) >>> 0) + (b << 16) + (c << 8) + d;
}

function intToIp(n: number): string {
  const u = n >>> 0;
  return [(u >>> 24) & 255, (u >>> 16) & 255, (u >>> 8) & 255, u & 255].join(".");
}

export interface ParsedCidr {
  /** Network (base) address, with host bits zeroed. */
  network: string;
  /** Prefix length, 0-32. */
  prefix: number;
}

/**
 * Parse a CIDR string (e.g. "192.168.1.0/24"). Returns the canonical network
 * address (host bits masked off) and the prefix, or null when malformed.
 */
export function parseCidr(value: string): ParsedCidr | null {
  const match = value.trim().match(/^(.+)\/(\d{1,2})$/);
  if (!match) return null;
  const prefix = Number(match[2]);
  if (prefix < 0 || prefix > 32) return null;
  const ipInt = ipToInt(match[1]);
  if (ipInt == null) return null;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return { network: intToIp((ipInt & mask) >>> 0), prefix };
}

export function isValidCidr(value: string): boolean {
  return parseCidr(value) !== null;
}

/**
 * The n-th usable host address inside `cidr` (n=1 → first usable host, i.e.
 * network + 1). Returns null when the subnet is malformed or `n` falls outside
 * the usable range. For ordinary subnets (prefix ≤ 30) the network and
 * broadcast addresses are excluded; /31 and /32 have no conventional usable
 * range, so we just bound by the block size.
 */
export function nthHost(cidr: string, n: number): string | null {
  const parsed = parseCidr(cidr);
  if (!parsed) return null;
  const networkInt = ipToInt(parsed.network);
  if (networkInt == null) return null;
  const size = 2 ** (32 - parsed.prefix);
  const candidate = networkInt + n;
  if (parsed.prefix <= 30) {
    const broadcastInt = networkInt + size - 1;
    if (candidate <= networkInt || candidate >= broadcastInt) return null;
    return intToIp(candidate);
  }
  if (candidate < networkInt || candidate > networkInt + size - 1) return null;
  return intToIp(candidate);
}

/**
 * The last usable host address inside `cidr` (broadcast - 1 for prefix ≤ 30).
 * Returns null when the subnet is malformed.
 */
export function lastHost(cidr: string): string | null {
  const parsed = parseCidr(cidr);
  if (!parsed) return null;
  const networkInt = ipToInt(parsed.network);
  if (networkInt == null) return null;
  const size = 2 ** (32 - parsed.prefix);
  if (parsed.prefix <= 30) return intToIp(networkInt + size - 2);
  return intToIp(networkInt + size - 1);
}
