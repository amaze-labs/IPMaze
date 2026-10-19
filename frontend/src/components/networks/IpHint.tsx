/**
 * The line under an IP field (#245): is the address free on the picked
 * network, and if not, who has it — said while typing instead of on Save.
 *
 * Read off what the app already loads: the network's allocated addresses
 * (`GET /api/networks/{id}/addresses`, the Networks page's cache key) and
 * the network row (subnet, gateway, DHCP pool). The API stays the
 * authority: this line informs, Save still validates.
 */
import { useQuery } from "@tanstack/react-query";

import { listNetworkAddresses } from "@/api/endpoints/networks";
import type { Network, NetworkAddress } from "@/api/schemas";
import { ipInCidr, looksLikeIp } from "@/lib/ip";
import { ipToInt } from "@/lib/subnet";
import { cn } from "@/lib/utils";

/** What owns the address being edited: its own row is never a conflict. */
export interface IpHintSelf {
  interfaceId?: string | null;
  vipId?: string | null;
  applianceId?: string | null;
}

type Tone = "error" | "warning" | "muted";

/** One address as a comparable key: an integer for IPv4, else lowercase. */
const key = (ip: string) => (ip.includes(".") ? String(ipToInt(ip)) : ip.toLowerCase());

export function ipHint(
  ip: string,
  net: Network,
  rows: NetworkAddress[],
  role: "interface" | "vip" | "appliance",
  self: IpHintSelf
): { tone: Tone; text: string } | null {
  if (!looksLikeIp(ip)) return null;
  if (!ipInCidr(ip, net.subnet)) return { tone: "error", text: `outside ${net.subnet}` };

  const k = key(ip);
  const row = rows.find((r) => key(r.ip) === k);
  const mine =
    !!row &&
    ((!!self.interfaceId && row.interface_id === self.interfaceId) ||
      (!!self.vipId && row.vip_id === self.vipId) ||
      (!!self.applianceId && row.appliance_id === self.applianceId));

  // "the network address" / "the broadcast address".
  if (row?.kind === "reserved") return { tone: "error", text: `the ${row.label?.toLowerCase() ?? "reserved address"}` };
  if (row && !mine) {
    if (row.kind === "host") return { tone: "error", text: `used by ${row.hostname} · ${row.interface}` };
    if (row.kind === "vip") return { tone: "error", text: `used by VIP ${row.hostname}` };
    if (row.kind === "appliance") return { tone: "error", text: `management IP of ${row.hostname}` };
    // An owner taking a reservation uses it up (#246): allowed, but said.
    if (row.kind === "reservation") return { tone: "warning", text: `reserved: ${row.label} — saving uses it` };
  }
  // The gateway, owned by nobody else: an interface can't take it, a VIP
  // (CARP/VRRP) or the router's own management address can.
  if (net.gateway && key(net.gateway) === k) {
    return role === "interface"
      ? { tone: "error", text: "the gateway — an interface can't take it" }
      : { tone: "muted", text: "the gateway" };
  }
  if (net.dhcp_start && net.dhcp_end && ip.includes(".")) {
    const n = ipToInt(ip);
    if (n >= ipToInt(net.dhcp_start) && n <= ipToInt(net.dhcp_end)) {
      return {
        tone: "warning",
        text: `inside the DHCP pool (${net.dhcp_start} – ${net.dhcp_end}): the DHCP server may lease it`,
      };
    }
  }
  return mine ? null : { tone: "muted", text: "free" };
}

const TONE: Record<Tone, string> = {
  error: "text-danger",
  warning: "text-warning",
  muted: "text-default-400",
};

export function IpHint({
  ip,
  network,
  role,
  self = {},
}: {
  ip: string;
  network: Network | undefined;
  role: "interface" | "vip" | "appliance";
  self?: IpHintSelf;
}) {
  const value = ip.trim();
  const ready = !!network && looksLikeIp(value);
  const addressesQ = useQuery({
    queryKey: ["networks", network?.id ?? null, "addresses"],
    queryFn: () => listNetworkAddresses(network!.id),
    enabled: ready,
  });
  if (!ready || !addressesQ.data) return null;
  const hint = ipHint(value, network, addressesQ.data, role, self);
  if (!hint) return null;
  return (
    <p role="status" className={cn("mt-1 pl-1 text-xs", TONE[hint.tone])}>
      {hint.text}
    </p>
  );
}
