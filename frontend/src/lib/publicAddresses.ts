/**
 * Public addresses (#610): reading one as it is typed, and saying a list
 * short. The API writes every value one way (`203.0.113.10`, `203.0.113.0/28`,
 * `2001:db8::1`); what is typed here is compared in that same form.
 */
import type { QueryClient } from "@tanstack/react-query";

import type { NetworkAddress } from "@/api/schemas";
import { hides } from "@/lib/hidden";

interface Parsed {
  v6: boolean;
  value: bigint;
  prefix: number;
}

const bits = (v6: boolean) => (v6 ? 128 : 32);

function v4Value(ip: string): bigint | null {
  const parts = ip.split(".");
  // No leading zero, as the API: "010" is 8 to some tools and 10 to others.
  if (parts.length !== 4 || !parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255)) return null;
  return parts.reduce((n, p) => n * 256n + BigInt(p), 0n);
}

function v6Value(ip: string): bigint | null {
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const [head, tail = []] = halves.map((h) => (h ? h.split(":") : []));
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array<string>(missing).fill("0"), ...tail];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  return groups.reduce((n, g) => n * 65536n + BigInt(`0x${g}`), 0n);
}

function parse(text: string): Parsed | null {
  const m = /^([0-9a-f.:]+)(?:\/(\d{1,3}))?$/i.exec(text.trim());
  if (!m) return null;
  const v6 = m[1].includes(":");
  const value = v6 ? v6Value(m[1]) : v4Value(m[1]);
  const prefix = m[2] === undefined ? bits(v6) : Number(m[2]);
  return value === null || prefix > bits(v6) ? null : { v6, value, prefix };
}

function write(v6: boolean, value: bigint): string {
  if (!v6) return [24n, 16n, 8n, 0n].map((s) => String((value >> s) & 255n)).join(".");
  const groups = Array.from({ length: 8 }, (_, i) => ((value >> BigInt(112 - 16 * i)) & 0xffffn).toString(16));
  // `::` is the longest run of two or more zero groups, the first on a tie.
  let at = -1;
  let len = 1;
  for (let i = 0; i < 8; i++) {
    let n = 0;
    while (i + n < 8 && groups[i + n] === "0") n++;
    if (n > len) [at, len] = [i, n];
  }
  return at < 0 ? groups.join(":") : `${groups.slice(0, at).join(":")}::${groups.slice(at + len).join(":")}`;
}

/**
 * What was typed, as the API writes it: `[value]`; `[subnet, ip]` for an IP
 * with a shorter prefix (`203.0.113.10/28`), which is two things: a line
 * records both, elsewhere the user says which; null = not an address.
 */
export function parsePublicAddress(text: string): string[] | null {
  const p = parse(text);
  if (!p) return null;
  const ip = write(p.v6, p.value);
  const host = BigInt(bits(p.v6) - p.prefix);
  if (!host) return [ip];
  const base = (p.value >> host) << host;
  const subnet = `${write(p.v6, base)}/${p.prefix}`;
  return base === p.value ? [subnet] : [subnet, ip];
}

/** `inner` is `outer` or inside it; each an IP or a subnet. */
export function addressContains(outer: string, inner: string): boolean {
  const a = parse(outer);
  const b = parse(inner);
  if (!a || !b || a.v6 !== b.v6 || a.prefix > b.prefix) return false;
  const host = BigInt(bits(a.v6) - a.prefix);
  return a.value >> host === b.value >> host;
}

/** Of the values that are or hold `address`, the narrowest; of two alike the
 *  last. A site's rows come by line, so their order doesn't say it. */
export function narrowestAround<T extends { address: string }>(rows: T[], address: string): T | undefined {
  return rows
    .filter((r) => addressContains(r.address, address))
    .reduce<T | undefined>((best, r) => (!best || addressContains(best.address, r.address) ? r : best), undefined);
}

// Twin of the API's list: nothing in these comes in from the Internet.
const PRIVATE = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16", "127.0.0.0/8", "fc00::/7", "fe80::/10"];
export const isPrivateAddress = (address: string) => PRIVATE.some((range) => addressContains(range, address));

/** An interface's or a VIP's public addresses next to its own IP: without the
 *  one that IS its own IP (a cloud VM with the public address on its NIC). */
export const extraPublicAddresses = (ip: string | null | undefined, addresses: string[]) => addresses.filter((a) => a !== ip);

/** A list where there is room for one: `198.51.100.24/30 +1`, the count being
 *  the others at the top — an IP inside a subnet of the list adds nothing.
 *  The rule of a site's `main_public_address`. */
export function publicAddressesText(addresses: string[]): string | null {
  const top = addresses.filter((a) => !addresses.some((o) => o !== a && addressContains(o, a)));
  return top.length > 1 ? `${top[0]} +${top.length - 1}` : (top[0] ?? null);
}

/** After any write of an address, or of what has one. */
export function invalidatePublicAddresses(queryClient: QueryClient): void {
  for (const key of ["sites", "hosts", "appliances", "networks", "interfaces", "vips"]) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
}

/** A `reservation` row that is a recorded public address on no machine
 *  (#610), not a reservation: there is nothing to release. */
export const isUnassignedPublic = (row: NetworkAddress) =>
  row.kind === "reservation" && !!row.public_address_id && !row.reservation_id;

/** An address of the network that something at a site this access doesn't see
 *  has as its public one (#784): taken, and nothing says by what. */
export const ownerHidden = (row: NetworkAddress) => hides(row, "interface_id", "vip_id", "appliance_id");
