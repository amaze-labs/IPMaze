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
import i18n from "@/i18n";
import { ipInCidr, looksLikeIp } from "@/lib/ip";
import { isUnassignedPublic } from "@/lib/publicAddresses";
import { ipToInt, parseSubnet } from "@/lib/subnet";
import { cn } from "@/lib/utils";

/** What owns the address being edited: its own row is never a conflict. */
export interface IpHintSelf {
  interfaceId?: string | null;
  vipId?: string | null;
  applianceId?: string | null;
  /** A hostless mesh member's own address (#401). */
  memberId?: string | null;
  /** A DHCP reservation (#607): in the pool or outside it are both right,
   *  so the pool is never a warning. */
  reserved?: boolean;
}

type Tone = "error" | "warning" | "muted";

/** One address as a comparable key: an integer for IPv4, else lowercase. */
const key = (ip: string) => (ip.includes(".") ? String(ipToInt(ip)) : ip.toLowerCase());

function ipHint(
  ip: string,
  net: Network,
  rows: NetworkAddress[],
  role: "interface" | "vip" | "appliance",
  self: IpHintSelf,
  routerHost: boolean
): { tone: Tone; text: string } | null {
  if (!looksLikeIp(ip)) return null;
  if (!ipInCidr(ip, net.subnet)) return { tone: "error", text: i18n.t("networks:ipHint.outside", { subnet: net.subnet }) };

  const k = key(ip);
  const row = rows.find((r) => key(r.ip) === k);
  const mine =
    !!row &&
    ((!!self.interfaceId && row.interface_id === self.interfaceId) ||
      (!!self.vipId && row.vip_id === self.vipId) ||
      (!!self.applianceId && row.appliance_id === self.applianceId) ||
      (!!self.memberId && row.member_id === self.memberId));

  // "the network address" / "the broadcast address".
  if (row?.kind === "reserved") {
    const p = parseSubnet(net.subnet);
    const text =
      p && key(p.base) === k
        ? i18n.t("networks:ipHint.networkAddress")
        : p && key(p.broadcast) === k
          ? i18n.t("networks:ipHint.broadcastAddress")
          : i18n.t("networks:ipHint.reserved", { what: row.label?.toLowerCase() ?? i18n.t("networks:ipHint.reservedAddress") });
    return { tone: "error", text };
  }
  if (row && !mine) {
    if (row.kind === "host") return { tone: "error", text: i18n.t("networks:ipHint.usedByHost", { host: row.hostname, iface: row.interface }) };
    if (row.kind === "vip") return { tone: "error", text: i18n.t("networks:ipHint.usedByVip", { name: row.hostname }) };
    if (row.kind === "appliance") return { tone: "error", text: i18n.t("networks:ipHint.usedByAppliance", { name: row.hostname }) };
    if (row.kind === "member") return { tone: "error", text: i18n.t("networks:ipHint.usedByMember", { name: row.hostname }) };
    // A public address of the site on no machine (#610): the interface or the
    // VIP that takes it gets it, an appliance is refused.
    if (isUnassignedPublic(row)) {
      return role === "appliance"
        ? { tone: "error", text: i18n.t("networks:ipHint.publicAddressMachine") }
        : { tone: "muted", text: i18n.t("networks:ipHint.publicAddress") };
    }
    // An owner taking a reservation uses it up (#246): allowed, but said.
    if (row.kind === "reservation") return { tone: "warning", text: i18n.t("networks:ipHint.reservation", { note: row.label }) };
  }
  // The gateway, owned by nobody else: a VIP (CARP/VRRP), an appliance's
  // address or an interface of a router host (#590) can take it,
  // any other interface can't.
  if (net.gateway && key(net.gateway) === k) {
    return role === "interface" && !routerHost
      ? { tone: "error", text: i18n.t("networks:ipHint.gatewayInterface") }
      : { tone: "muted", text: i18n.t("networks:ipHint.gateway") };
  }
  if (!self.reserved && net.dhcp_start && net.dhcp_end && ip.includes(".")) {
    const n = ipToInt(ip);
    if (n >= ipToInt(net.dhcp_start) && n <= ipToInt(net.dhcp_end)) {
      return {
        tone: "warning",
        text: i18n.t("networks:ipHint.inPool", { start: net.dhcp_start, end: net.dhcp_end }),
      };
    }
  }
  return mine ? null : { tone: "muted", text: i18n.t("networks:ipHint.free") };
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
  routerHost = false,
}: {
  ip: string;
  network: Network | undefined;
  role: "interface" | "vip" | "appliance";
  self?: IpHintSelf;
  /** An interface's host has the role `router`: it may own the gateway. */
  routerHost?: boolean;
}) {
  const value = ip.trim();
  const ready = !!network && looksLikeIp(value);
  const addressesQ = useQuery({
    queryKey: ["networks", network?.id ?? null, "addresses"],
    queryFn: () => listNetworkAddresses(network!.id),
    enabled: ready,
  });
  if (!ready || !addressesQ.data) return null;
  const hint = ipHint(value, network, addressesQ.data, role, self, routerHost);
  if (!hint) return null;
  return (
    <p role="status" className={cn("mt-1 pl-1 text-xs", TONE[hint.tone])}>
      {hint.text}
    </p>
  );
}
