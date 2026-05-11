/**
 * IPv4 / CIDR helpers.
 *
 * All numeric IPs are stored as unsigned 32-bit integers (use `>>> 0`).
 */

export interface ParsedSubnet {
  base: string; // network address, e.g. "192.168.1.0"
  broadcast: string; // last address, e.g. "192.168.1.255"
  prefix: number; // 0..32
  totalIps: number; // total addresses in the block
  startInt: number; // network int
  endInt: number; // broadcast int
  usableStartInt: number;
  usableEndInt: number;
  hasNetworkAddress: boolean; // false for /31, /32
  hasBroadcastAddress: boolean; // false for /31, /32
}

const IPV4_RE = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/;

export function ipToInt(ip: string): number {
  const parts = ip.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)
  ) {
    return Number.NaN;
  }
  return (
    ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0
  );
}

export function intToIp(n: number): string {
  return [
    (n >>> 24) & 0xff,
    (n >>> 16) & 0xff,
    (n >>> 8) & 0xff,
    n & 0xff,
  ].join(".");
}

export function parseSubnet(subnet: string): ParsedSubnet | null {
  const m = subnet.match(IPV4_RE);
  if (!m) return null;
  const ip = ipToInt(m[1]);
  const prefix = parseInt(m[2], 10);
  if (Number.isNaN(ip) || prefix < 0 || prefix > 32) return null;

  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const network = (ip & mask) >>> 0;
  const broadcast = (network | (~mask >>> 0)) >>> 0;
  const totalIps = broadcast - network + 1;

  // /31 (RFC 3021) and /32 don't reserve network/broadcast.
  const hasNetworkAddress = prefix < 31;
  const hasBroadcastAddress = prefix < 31;
  const usableStartInt = hasNetworkAddress ? network + 1 : network;
  const usableEndInt = hasBroadcastAddress ? broadcast - 1 : broadcast;

  return {
    base: intToIp(network),
    broadcast: intToIp(broadcast),
    prefix,
    totalIps,
    startInt: network,
    endInt: broadcast,
    usableStartInt,
    usableEndInt,
    hasNetworkAddress,
    hasBroadcastAddress,
  };
}

export function isIpInRange(
  ipInt: number,
  startInt: number,
  endInt: number
): boolean {
  return ipInt >= startInt && ipInt <= endInt;
}
