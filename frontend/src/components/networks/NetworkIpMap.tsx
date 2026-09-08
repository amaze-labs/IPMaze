import { memo, useDeferredValue, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Chip, Input } from "@heroui/react";
import {
  Waypoints,
  Ban,
  Cable,
  Cpu,
  HardDrive,
  Radio,
  Router,
  Search,
  ShieldAlert,
  Sparkles,
} from "lucide-react";

import {
  Cluster,
  Host,
  Interface,
  Network,
  NetworkAppliance,
  Vip,
} from "@/api/schemas";
import { CopyableValue } from "@/components/common/CopyableValue";
import { clusterColor } from "@/lib/clusterColor";
import { intToIp, ipToInt, parseSubnet } from "@/lib/subnet";

/**
 * Embedded IP map: the read-only view of every IP in a network with
 * search, filter and per-IP context (host / VIP / interface / cluster).
 *
 * This file owns ALL the rendering logic. `NetworkIpMapModal` is now a
 * thin wrapper that drops this component inside a HeroUI Modal — handy
 * for the list-page launcher — while the resource details page uses
 * this component directly as a section, with no modal chrome.
 */

/**
 * Pick the right Lucide icon for a host based on its kind. VIPs are NOT
 * hosts anymore; the IP-map row uses Waypoints directly for `row.vip`.
 */
function hostKindIcon(kind: string | undefined | null) {
  if (kind === "virtual") return Cpu;
  return HardDrive;
}

/**
 * Compute the navigation target for a row: hosts win over vips when
 * both happen to be present (a host with an interface on the IP).
 * Returns null when the row carries neither — e.g. free slots,
 * gateway / network / broadcast rows.
 */
function rowLinkTarget(row: IpRow): string | null {
  if (row.host) return `/hosts/${row.host.id}`;
  if (row.vip) return `/vips/${row.vip.id}`;
  // No appliance detail route yet — link to the appliances list.
  if (row.appliance) return `/appliances`;
  return null;
}

export type IpStatus =
  | "network"
  | "broadcast"
  | "gateway"
  | "used"
  | "vip"
  | "appliance"
  | "dhcp"
  | "free";

export type FilterMode =
  | "all"
  | "used"
  | "dhcp"
  | "free"
  | "reserved";

interface IpRow {
  ipInt: number;
  ip: string;
  status: IpStatus;
  isDhcp: boolean;
  isGateway: boolean;
  iface?: Interface;
  host?: Host;
  vip?: Vip;
  appliance?: NetworkAppliance;
}

/**
 * Hard cap on full enumeration. Anything bigger only renders the meaningful
 * rows (used / dhcp boundaries / gateway / reserved) — listing 65k+ free IPs
 * for a /16 would crash the UI for no benefit.
 */
const FULL_ENUM_LIMIT = 4096;

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none h-9",
  // Use a darker placeholder so the empty "Search…" reads as more
  // discreet, matching the search-icon tint.
  input: "text-sm placeholder:text-default-600",
};

const statusMeta: Record<
  IpStatus,
  { label: string; chip: string; text: string; icon: typeof Cable }
> = {
  gateway: {
    label: "Gateway",
    // Hardcoded violet — gateway is a categorical marker, not the user's
    // theme accent, so it has to stay stable when the accent rotates.
    chip: "bg-violet-500/15 border-violet-500/30",
    text: "text-violet-400",
    icon: Router,
  },
  used: {
    label: "Used",
    chip: "bg-success/15 border-success/30",
    text: "text-success",
    icon: Cable,
  },
  vip: {
    label: "VIP",
    chip: "bg-pink-500/15 border-pink-500/30",
    text: "text-pink-400",
    icon: Waypoints,
  },
  appliance: {
    label: "Appliance",
    chip: "bg-primary/15 border-primary/30",
    text: "text-primary",
    icon: Router,
  },
  dhcp: {
    label: "DHCP",
    chip: "bg-secondary/15 border-secondary/30",
    text: "text-secondary",
    icon: Radio,
  },
  free: {
    label: "Free",
    chip: "bg-foreground/[0.04] border-foreground/[0.08]",
    text: "text-default-400",
    icon: Sparkles,
  },
  network: {
    label: "Network",
    chip: "bg-warning/10 border-warning/25",
    text: "text-warning",
    icon: ShieldAlert,
  },
  broadcast: {
    label: "Broadcast",
    chip: "bg-warning/10 border-warning/25",
    text: "text-warning",
    icon: Ban,
  },
};

interface NetworkIpMapProps {
  network: Network;
  interfaces: Interface[];
  hosts: Host[];
  vips: Vip[];
  clusters: Cluster[];
  /** Appliances; their management IP on this network shows as used. */
  appliances?: NetworkAppliance[];
  /**
   * When `true` the body uses the available height of its parent (i.e.
   * the modal body). When `false` (default for embedded use in the
   * details page) the table grows with its content up to a max-height
   * so it stays scrollable internally rather than pushing the rest of
   * the page off-screen.
   */
  fillParent?: boolean;
  /**
   * Show the stats strip (Total / Used / VIPs / Gateway / DHCP / Free)
   * above the toolbar. Defaults to `true`.
   */
  showStats?: boolean;
}

export function NetworkIpMap({
  network,
  interfaces,
  hosts,
  vips,
  clusters,
  appliances = [],
  fillParent = false,
  showStats = true,
}: NetworkIpMapProps) {
  const clustersById = useMemo(
    () => new Map(clusters.map((c) => [c.id, c])),
    [clusters]
  );
  const [filter, setFilter] = useState<FilterMode>("all");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);

  const parsed = useMemo(() => parseSubnet(network.subnet), [network.subnet]);

  const networkInterfaces = useMemo(
    () => interfaces.filter((i) => i.network_id === network.id),
    [interfaces, network.id]
  );
  const networkVips = useMemo(
    () => vips.filter((v) => v.network_id === network.id),
    [vips, network.id]
  );
  const interfacesByIp = useMemo(() => {
    const m = new Map<string, Interface>();
    // IP-less interfaces have no slot on the address grid — skip them.
    for (const iface of networkInterfaces) {
      if (iface.ip) m.set(iface.ip, iface);
    }
    return m;
  }, [networkInterfaces]);
  const vipsByIp = useMemo(() => {
    const m = new Map<string, Vip>();
    for (const v of networkVips) m.set(v.ip, v);
    return m;
  }, [networkVips]);
  // Appliances whose management IP lives on THIS network, keyed by that IP.
  const networkAppliances = useMemo(
    () =>
      appliances.filter(
        (a) => a.management_network_id === network.id && !!a.management_ip,
      ),
    [appliances, network.id]
  );
  const appliancesByIp = useMemo(() => {
    const m = new Map<string, NetworkAppliance>();
    for (const a of networkAppliances) {
      if (a.management_ip) m.set(a.management_ip, a);
    }
    return m;
  }, [networkAppliances]);
  const hostsById = useMemo(
    () => new Map(hosts.map((h) => [h.id, h])),
    [hosts]
  );
  const dhcpStartInt = useMemo(
    () => (network.dhcp_start ? ipToInt(network.dhcp_start) : null),
    [network.dhcp_start]
  );
  const dhcpEndInt = useMemo(
    () => (network.dhcp_end ? ipToInt(network.dhcp_end) : null),
    [network.dhcp_end]
  );
  const gatewayInt = useMemo(
    () => (network.gateway ? ipToInt(network.gateway) : null),
    [network.gateway]
  );

  const tooLarge = !!parsed && parsed.totalIps > FULL_ENUM_LIMIT;

  const allRows = useMemo<IpRow[]>(() => {
    if (!parsed) return [];
    const rows: IpRow[] = [];
    const buildRow = (ipInt: number): IpRow => {
      const ip = intToIp(ipInt);
      const iface = interfacesByIp.get(ip);
      const vip = vipsByIp.get(ip);
      const appliance = appliancesByIp.get(ip);
      const host = iface ? hostsById.get(iface.host_id) : undefined;
      const isDhcp =
        dhcpStartInt !== null &&
        dhcpEndInt !== null &&
        !Number.isNaN(dhcpStartInt) &&
        !Number.isNaN(dhcpEndInt) &&
        ipInt >= dhcpStartInt &&
        ipInt <= dhcpEndInt;
      const isGateway = gatewayInt !== null && ipInt === gatewayInt;

      let status: IpStatus = "free";
      if (parsed.hasNetworkAddress && ipInt === parsed.startInt) {
        status = "network";
      } else if (parsed.hasBroadcastAddress && ipInt === parsed.endInt) {
        status = "broadcast";
      } else if (iface) {
        status = "used";
      } else if (vip) {
        status = "vip";
      } else if (appliance) {
        status = "appliance";
      } else if (isGateway) {
        status = "gateway";
      } else if (isDhcp) {
        status = "dhcp";
      }

      return {
        ipInt,
        ip,
        status,
        isDhcp,
        isGateway,
        iface,
        vip,
        appliance,
        host,
      };
    };

    if (!tooLarge) {
      for (let i = parsed.startInt; i <= parsed.endInt; i++) {
        rows.push(buildRow(i));
      }
      return rows;
    }

    const interesting = new Set<number>();
    if (parsed.hasNetworkAddress) interesting.add(parsed.startInt);
    if (parsed.hasBroadcastAddress) interesting.add(parsed.endInt);
    if (gatewayInt !== null) interesting.add(gatewayInt);
    if (dhcpStartInt !== null) interesting.add(dhcpStartInt);
    if (dhcpEndInt !== null) interesting.add(dhcpEndInt);
    for (const iface of networkInterfaces) {
      if (!iface.ip) continue;
      const n = ipToInt(iface.ip);
      if (!Number.isNaN(n)) interesting.add(n);
    }
    for (const v of networkVips) {
      const n = ipToInt(v.ip);
      if (!Number.isNaN(n)) interesting.add(n);
    }
    for (const a of networkAppliances) {
      const n = a.management_ip ? ipToInt(a.management_ip) : NaN;
      if (!Number.isNaN(n)) interesting.add(n);
    }

    const sorted = Array.from(interesting)
      .filter((n) => n >= parsed.startInt && n <= parsed.endInt)
      .sort((a, b) => a - b);
    for (const ipInt of sorted) rows.push(buildRow(ipInt));
    return rows;
  }, [
    parsed,
    interfacesByIp,
    networkInterfaces,
    vipsByIp,
    networkVips,
    appliancesByIp,
    networkAppliances,
    hostsById,
    dhcpStartInt,
    dhcpEndInt,
    gatewayInt,
    tooLarge,
  ]);

  const stats = useMemo(() => {
    if (!parsed)
      return {
        total: 0,
        used: 0,
        vips: 0,
        appliances: 0,
        dhcp: 0,
        dhcpClients: 0,
        free: 0,
        reserved: 0,
        gateway: 0,
      };
    // Used = the addresses this network actually hands out to interfaces: the
    // static ones we assigned plus the DHCP clients, which consume an address
    // even though we never see it (#134). An interface with no addressing at
    // all — a bridge member, a trunk port — consumes nothing and is excluded.
    const used = networkInterfaces.filter(
      (i) => i.ip || i.addressing === "dhcp"
    ).length;
    const vipsCount = networkVips.length;
    const appliancesCount = networkAppliances.length;
    const reserved =
      (parsed.hasNetworkAddress ? 1 : 0) +
      (parsed.hasBroadcastAddress ? 1 : 0);
    const gateway = gatewayInt !== null ? 1 : 0;
    const dhcpRange =
      dhcpStartInt !== null && dhcpEndInt !== null
        ? Math.max(0, dhcpEndInt - dhcpStartInt + 1)
        : 0;
    const freeApprox = Math.max(
      0,
      parsed.totalIps -
        used -
        vipsCount -
        appliancesCount -
        reserved -
        (gateway ? 1 : 0)
    );
    return {
      total: parsed.totalIps,
      used,
      vips: vipsCount,
      appliances: appliancesCount,
      dhcp: dhcpRange,
      // Hosts we know are on this network via DHCP. They have no slot on the
      // address grid — we do not know which lease they hold — so this counter
      // is the only place they are visible.
      dhcpClients: networkInterfaces.filter((i) => i.addressing === "dhcp")
        .length,
      free: freeApprox,
      reserved,
      gateway,
    };
  }, [
    parsed,
    // The whole list, not just its length: Used and the client count now read
    // each row's ip/addressing, so a static→DHCP flip must recompute.
    networkInterfaces,
    networkVips.length,
    networkAppliances.length,
    gatewayInt,
    dhcpStartInt,
    dhcpEndInt,
  ]);

  const visibleRows = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return allRows.filter((row) => {
      switch (filter) {
        case "used":
          if (row.status === "free" || row.status === "dhcp") return false;
          break;
        case "dhcp":
          if (!row.isDhcp) return false;
          break;
        case "free":
          if (row.status !== "free") return false;
          break;
        case "reserved":
          if (
            row.status !== "network" &&
            row.status !== "broadcast" &&
            row.status !== "gateway"
          )
            return false;
          break;
        case "all":
        default:
          break;
      }

      if (q) {
        const haystack = [
          row.ip,
          row.iface?.name,
          row.iface?.mac,
          row.host?.hostname,
          row.host?.description,
          row.vip?.hostname,
          row.vip?.description,
          row.vip?.mac,
          row.appliance?.name,
          row.appliance?.model,
          row.appliance?.management_mac,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [allRows, filter, deferredSearch]);

  if (!parsed) {
    return (
      <div className="px-5 py-6">
        <p className="text-sm text-default-500">
          Could not parse{" "}
          <span className="font-mono">{network.subnet}</span> as a valid IPv4
          CIDR.
        </p>
      </div>
    );
  }

  // The shell uses flex-col so the scroll area takes the remaining
  // height when fillParent is true (modal context). When fillParent is
  // false (embedded in a details page) we cap the inner scroller to a
  // viewport-relative height so the table stays bounded without
  // pushing the rest of the page off-screen.
  return (
    <div
      className={
        fillParent
          ? "flex flex-col min-h-0 h-full gap-3 p-4 sm:p-5"
          : "flex flex-col gap-3 p-4 sm:p-5"
      }
    >
      {showStats && (
        <div className="flex flex-wrap gap-2 shrink-0">
          <StatChip label="Total" value={stats.total} tone="default" />
          <StatChip label="Used" value={stats.used} tone="success" />
          {stats.vips > 0 && (
            <StatChip label="VIPs" value={stats.vips} tone="pink" />
          )}
          {stats.appliances > 0 && (
            <StatChip
              label="Appliances"
              value={stats.appliances}
              tone="primary"
            />
          )}
          {stats.gateway > 0 && (
            <StatChip label="Gateway" value={1} tone="violet" />
          )}
          {stats.dhcp > 0 && (
            <StatChip label="DHCP pool" value={stats.dhcp} tone="secondary" />
          )}
          {stats.dhcpClients > 0 && (
            <StatChip
              label="DHCP clients"
              value={stats.dhcpClients}
              tone="secondary"
            />
          )}
          {stats.reserved > 0 && (
            <StatChip label="Reserved" value={stats.reserved} tone="warning" />
          )}
          <StatChip label="Free" value={stats.free} tone="default" />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <Input
          aria-label="Search IPs"
          placeholder="Search…"
          value={search}
          onValueChange={setSearch}
          startContent={<Search size={14} className="text-default-500" />}
          variant="bordered"
          radius="md"
          classNames={inputClassNames}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck="false"
          isClearable
          onClear={() => setSearch("")}
          className="basis-full sm:basis-0 sm:flex-1 sm:min-w-[220px]"
        />
        <FilterPills value={filter} onChange={setFilter} />
      </div>

      {tooLarge && (
        <div className="rounded-2xl bg-warning/10 border border-warning/25 px-4 py-2.5 text-xs text-warning leading-relaxed shrink-0">
          This subnet is large ({stats.total.toLocaleString()} IPs). Showing
          only used, gateway, DHCP boundaries and reserved addresses. Switch
          to a smaller subnet to see every IP.
        </div>
      )}

      <div
        className={
          fillParent
            ? "rounded-2xl border border-foreground/[0.06] bg-foreground/[0.02] overflow-hidden flex-1 min-h-0"
            : "rounded-2xl border border-foreground/[0.06] bg-foreground/[0.02] overflow-hidden"
        }
      >
        {/*
          When `fillParent`, the outer flex item gives this div a
          determined height and `h-full` works. When embedded (no
          determined parent height), `h-full` resolves to nothing, so
          we cap the inner scroller directly with `max-h-[60vh]`
          instead — that gives a bounded, scrollable region even
          without a parent height.
        */}
        <div
          className={
            fillParent
              ? "h-full overflow-auto overscroll-contain"
              : "max-h-[60vh] overflow-auto overscroll-contain"
          }
        >
          <ul className="md:hidden divide-y divide-foreground/[0.05]">
            {visibleRows.length === 0 ? (
              <li className="py-10 text-center text-sm text-default-500">
                No IPs match these filters.
              </li>
            ) : (
              visibleRows.map((row) => (
                <MobileIpRow
                  key={row.ipInt}
                  row={row}
                  clustersById={clustersById}
                />
              ))
            )}
          </ul>

          <table
            aria-label="IP map"
            className="hidden md:table min-w-full text-sm border-collapse"
          >
            <thead>
              <tr>
                {[
                  "IP",
                  "Status",
                  "Host",
                  "Cluster",
                  "Interface",
                  "MAC address",
                  "Details",
                ].map((label) => (
                  <th
                    key={label}
                    className="sticky top-0 z-20 h-10 bg-content2 text-[10px] uppercase tracking-[0.18em] font-medium text-default-400 border-b border-foreground/[0.08] first:pl-5 last:pr-5 px-3 text-left shadow-[0_1px_0_0_rgba(255,255,255,0.04)]"
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="py-10 text-center text-sm text-default-500"
                  >
                    No IPs match these filters.
                  </td>
                </tr>
              ) : (
                visibleRows.map((row) => (
                  <IpMapRow
                    key={row.ipInt}
                    row={row}
                    clustersById={clustersById}
                  />
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="text-[11px] text-default-500 px-1 leading-relaxed shrink-0">
        Showing {visibleRows.length.toLocaleString()} of{" "}
        {allRows.length.toLocaleString()} rows
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
//  Sub-components
// ---------------------------------------------------------------------------

interface StatChipProps {
  label: string;
  value: number;
  tone:
    | "default"
    | "violet"
    | "secondary"
    | "success"
    | "warning"
    | "pink"
    | "primary";
}

export function StatChip({ label, value, tone }: StatChipProps) {
  const toneClass = {
    default: "bg-foreground/[0.04] border-foreground/[0.08] text-default-400",
    // `violet` is the gateway tone — hardcoded so it doesn't follow the
    // user-picked accent (gateway is a categorical marker).
    violet: "bg-violet-500/10 border-violet-500/25 text-violet-400",
    secondary: "bg-secondary/10 border-secondary/25 text-secondary",
    success: "bg-success/10 border-success/25 text-success",
    warning: "bg-warning/10 border-warning/25 text-warning",
    pink: "bg-pink-500/10 border-pink-500/25 text-pink-400",
    // `primary` follows the user's accent — used for appliances.
    primary: "bg-primary/10 border-primary/25 text-primary",
  }[tone];

  return (
    <div
      className={`inline-flex items-center gap-2 h-7 px-3 rounded-full border ${toneClass}`}
    >
      <span className="text-[9px] uppercase tracking-[0.2em] font-medium opacity-80">
        {label}
      </span>
      <span className="font-mono text-xs font-semibold tabular-nums">
        {value.toLocaleString()}
      </span>
    </div>
  );
}

function DetailFlag({
  label,
  tone,
}: {
  label: string;
  tone: "violet" | "secondary" | "warning";
}) {
  const toneClass = {
    // See StatChip — `violet` is the gateway-stable hardcoded tone.
    violet: "bg-violet-500/10 border-violet-500/25 text-violet-400",
    secondary: "bg-secondary/10 border-secondary/25 text-secondary",
    warning: "bg-warning/10 border-warning/25 text-warning",
  }[tone];
  return (
    <span
      className={`inline-flex items-center h-5 px-2 rounded-full border text-[9px] uppercase tracking-wider font-medium ${toneClass}`}
    >
      {label}
    </span>
  );
}

// Mobile compact row — same content as IpMapRow but stacked vertically.
const MobileIpRow = memo(function MobileIpRow({
  row,
  clustersById,
}: {
  row: IpRow;
  clustersById: Map<string, Cluster>;
}) {
  const meta = statusMeta[row.status];
  const Icon = meta.icon;
  const HostIcon = hostKindIcon(row.host?.kind);
  const flagGateway = row.status !== "gateway" && row.isGateway;
  const flagDhcp = row.status !== "dhcp" && row.isDhcp;
  const flagTagged = !!row.iface?.tagged;
  const description =
    row.host?.description?.trim() ||
    row.vip?.description?.trim() ||
    row.appliance?.description?.trim();
  const mac = row.iface?.mac ?? row.vip?.mac ?? row.appliance?.management_mac;
  const clusterId = row.host?.cluster_id ?? row.vip?.cluster_id ?? null;
  const mobileCluster = clusterId ? clustersById.get(clusterId) : undefined;
  const mobileClusterColor = mobileCluster
    ? clusterColor(mobileCluster.id)
    : null;
  const linkTo = rowLinkTarget(row);

  // The full row body is identical whether the row links somewhere or
  // not — we wrap it in a <Link> only when there's a destination.
  const body = (
    <div className="px-3 py-2.5 flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <CopyableValue
          value={row.ip}
          kind="IP"
          className="font-mono text-foreground tabular-nums text-sm"
        />
        <Chip
          size="sm"
          variant="flat"
          startContent={<Icon size={10} className="ml-1" />}
          classNames={{
            base: `h-5 border ${meta.chip} shrink-0`,
            content: `text-[9px] uppercase tracking-wider px-1.5 font-medium ${meta.text}`,
          }}
        >
          {meta.label}
        </Chip>
      </div>
      {(row.host || row.vip || row.iface || row.appliance) && (
        <div className="flex items-center gap-2 text-[11px] text-default-500 min-w-0">
          {row.host && (
            <span className="inline-flex items-center gap-1 min-w-0">
              <HostIcon
                size={11}
                className="text-default-400 shrink-0"
              />
              <span className="font-mono truncate text-foreground/80">
                {row.host.hostname}
              </span>
            </span>
          )}
          {row.vip && !row.host && (
            <span className="inline-flex items-center gap-1 min-w-0">
              <Waypoints
                size={11}
                className="text-default-400 shrink-0"
              />
              <span className="font-mono truncate text-foreground/80">
                {row.vip.hostname}
              </span>
            </span>
          )}
          {row.appliance && !row.host && !row.vip && (
            <span className="inline-flex items-center gap-1 min-w-0">
              <Router size={11} className="text-default-400 shrink-0" />
              <span className="font-mono truncate text-foreground/80">
                {row.appliance.name}
              </span>
            </span>
          )}
          {row.iface && (
            <span className="inline-flex items-center gap-1 min-w-0">
              <Cable size={11} className="text-default-400 shrink-0" />
              <span className="font-mono truncate">{row.iface.name}</span>
            </span>
          )}
        </div>
      )}
      {mac && (
        <div className="leading-snug">
          <CopyableValue
            value={mac}
            kind="MAC"
            className="text-[10px] text-default-500 font-mono uppercase tracking-wider"
          />
        </div>
      )}
      {description && (
        <div className="text-[11px] text-default-500 line-clamp-2 leading-snug">
          {description}
        </div>
      )}
      {(flagGateway || flagDhcp || flagTagged || mobileCluster) && (
        <div className="flex flex-wrap gap-1">
          {mobileCluster && mobileClusterColor && (
            <span
              className="inline-flex items-center h-5 px-2 rounded-full border text-[9px] uppercase tracking-wider font-medium whitespace-nowrap"
              style={{
                borderColor: mobileClusterColor.borderColor,
                color: mobileClusterColor.color,
              }}
            >
              {mobileCluster.name}
            </span>
          )}
          {flagGateway && <DetailFlag label="Gateway" tone="violet" />}
          {flagDhcp && <DetailFlag label="DHCP" tone="secondary" />}
          {flagTagged && <DetailFlag label="Tagged" tone="warning" />}
        </div>
      )}
    </div>
  );

  return (
    <li>
      {linkTo ? (
        <Link
          to={linkTo}
          className="block hover:bg-foreground/[0.04] transition-colors"
        >
          {body}
        </Link>
      ) : (
        body
      )}
    </li>
  );
});

const IpMapRow = memo(function IpMapRow({
  row,
  clustersById,
}: {
  row: IpRow;
  clustersById: Map<string, Cluster>;
}) {
  const navigate = useNavigate();
  const meta = statusMeta[row.status];
  const Icon = meta.icon;
  const HostIcon = hostKindIcon(row.host?.kind);
  const flagGateway = row.status !== "gateway" && row.isGateway;
  const flagDhcp = row.status !== "dhcp" && row.isDhcp;
  const flagTagged = !!row.iface?.tagged;
  const description =
    row.host?.description?.trim() ||
    row.vip?.description?.trim() ||
    row.appliance?.description?.trim();
  const hasAnyDetail = !!description || flagGateway || flagDhcp || flagTagged;
  const ownerName =
    row.host?.hostname || row.vip?.hostname || row.appliance?.name;
  const ownerIcon = row.vip ? Waypoints : row.appliance ? Router : HostIcon;
  const clusterId = row.host?.cluster_id ?? row.vip?.cluster_id ?? null;
  const cluster = clusterId ? clustersById.get(clusterId) : undefined;
  const mac = row.iface?.mac ?? row.vip?.mac ?? row.appliance?.management_mac;
  const linkTo = rowLinkTarget(row);

  // We can't wrap a <tr> in a <Link> (invalid HTML), so we replicate
  // browser-link semantics on the row with explicit handlers:
  //   - left click             → navigate same tab
  //   - ctrl/meta + left click → new tab (window.open)
  //   - middle click           → new tab (via onAuxClick + button=1)
  const handleClick = (e: React.MouseEvent<HTMLTableRowElement>) => {
    if (!linkTo) return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      window.open(linkTo, "_blank", "noopener,noreferrer");
      return;
    }
    navigate(linkTo);
  };
  const handleAuxClick = (e: React.MouseEvent<HTMLTableRowElement>) => {
    if (!linkTo) return;
    if (e.button === 1) {
      e.preventDefault();
      window.open(linkTo, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <tr
      className={
        "border-b border-foreground/[0.04]" +
        (linkTo
          ? " cursor-pointer hover:bg-foreground/[0.03] transition-colors"
          : "")
      }
      onClick={linkTo ? handleClick : undefined}
      onAuxClick={linkTo ? handleAuxClick : undefined}
    >
      <td className="py-2.5 px-3 pl-5">
        <CopyableValue
          value={row.ip}
          kind="IP"
          className="font-mono text-foreground tabular-nums"
        />
      </td>
      <td className="py-2.5 px-3">
        <Chip
          size="sm"
          variant="flat"
          startContent={<Icon size={10} className="ml-1" />}
          classNames={{
            base: `h-6 border ${meta.chip}`,
            content: `text-[10px] uppercase tracking-wider px-1.5 font-medium ${meta.text}`,
          }}
        >
          {meta.label}
        </Chip>
      </td>
      <td className="py-2.5 px-3">
        {ownerName ? (
          <div className="flex items-center gap-2 min-w-0">
            {(() => {
              const Icn = ownerIcon;
              return <Icn size={12} className="text-default-400 shrink-0" />;
            })()}
            <span className="font-mono text-xs truncate">{ownerName}</span>
          </div>
        ) : (
          <span className="text-default-400/60 italic text-xs">—</span>
        )}
      </td>
      <td className="py-2.5 px-3">
        {cluster ? (
          (() => {
            const color = clusterColor(cluster.id);
            return (
              <span
                className="inline-flex items-center h-5 px-2 rounded-full border text-[9px] uppercase tracking-wider font-medium whitespace-nowrap"
                style={{
                  borderColor: color.borderColor,
                  color: color.color,
                }}
              >
                {cluster.name}
              </span>
            );
          })()
        ) : (
          <span className="text-default-400/60 italic text-xs">—</span>
        )}
      </td>
      <td className="py-2.5 px-3">
        {row.iface ? (
          <div className="flex items-center gap-1.5 min-w-0">
            <Cable size={11} className="text-default-400 shrink-0" />
            <span className="font-mono text-xs truncate">
              {row.iface.name}
            </span>
          </div>
        ) : (
          <span className="text-default-400/60 italic text-xs">—</span>
        )}
      </td>
      <td className="py-2.5 px-3">
        {mac ? (
          <CopyableValue
            value={mac}
            kind="MAC"
            className="font-mono text-xs text-default-500 uppercase tracking-wider tabular-nums"
          />
        ) : (
          <span className="text-default-400/60 italic text-xs">—</span>
        )}
      </td>
      <td className="py-2.5 px-3 pr-5 max-w-[320px]">
        {hasAnyDetail ? (
          <div className="flex flex-col gap-1 min-w-0">
            {description && (
              <span
                className="text-xs text-default-500 line-clamp-2 leading-snug"
                title={description}
              >
                {description}
              </span>
            )}
            {(flagGateway || flagDhcp || flagTagged) && (
              <div className="flex flex-wrap gap-1">
                {flagGateway && (
                  <DetailFlag label="Gateway" tone="violet" />
                )}
                {flagDhcp && <DetailFlag label="DHCP" tone="secondary" />}
                {flagTagged && <DetailFlag label="Tagged" tone="warning" />}
              </div>
            )}
          </div>
        ) : (
          <span className="text-default-400/40 text-xs">—</span>
        )}
      </td>
    </tr>
  );
});

interface FilterPillsProps {
  value: FilterMode;
  onChange: (m: FilterMode) => void;
}

function FilterPills({ value, onChange }: FilterPillsProps) {
  const pills: { key: FilterMode; label: string }[] = [
    { key: "all", label: "All" },
    { key: "used", label: "Used" },
    { key: "dhcp", label: "DHCP" },
    { key: "free", label: "Free" },
    { key: "reserved", label: "Reserved" },
  ];
  return (
    <div className="max-w-full overflow-x-auto rounded-full">
      <div className="inline-flex items-center gap-1 p-1 rounded-full bg-foreground/[0.03] border border-foreground/[0.06]">
        {pills.map((p) => {
          const active = value === p.key;
          return (
            <button
              key={p.key}
              type="button"
              onClick={() => onChange(p.key)}
              className={
                active
                  ? "shrink-0 px-3 h-7 rounded-full text-[11px] font-medium uppercase tracking-wider bg-foreground/[0.08] text-foreground transition-colors"
                  : "shrink-0 px-3 h-7 rounded-full text-[11px] font-medium uppercase tracking-wider text-default-400 hover:text-foreground hover:bg-foreground/[0.04] transition-colors"
              }
            >
              {p.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
