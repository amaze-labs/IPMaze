import { memo, useDeferredValue, useMemo, useState } from "react";
import {
  Button,
  Chip,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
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

/**
 * Pick the right Lucide icon for a host based on its kind. VIPs are NOT
 * hosts anymore; the IP-map row uses Waypoints directly for `row.vip`.
 */
function hostKindIcon(kind: string | undefined | null) {
  if (kind === "virtual") return Cpu;
  return HardDrive;
}

import { Cluster, Host, Interface, Network, Vip } from "@/api/schemas";
import { clusterColor } from "@/lib/clusterColor";
import { intToIp, ipToInt, parseSubnet } from "@/lib/subnet";

interface NetworkIpMapModalProps {
  isOpen: boolean;
  onClose: () => void;
  network: Network;
  interfaces: Interface[];
  hosts: Host[];
  vips: Vip[];
  clusters: Cluster[];
}

type IpStatus =
  | "network"
  | "broadcast"
  | "gateway"
  | "used"
  | "vip"
  | "dhcp"
  | "free";

type FilterMode =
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
  input: "text-sm placeholder:text-default-500",
};

const statusMeta: Record<
  IpStatus,
  { label: string; chip: string; text: string; icon: typeof Cable }
> = {
  gateway: {
    label: "Gateway",
    chip: "bg-primary/15 border-primary/30",
    text: "text-primary-300",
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
    // Pink (#EC4899): the only tone that stays clearly distinct from
    // Gateway (primary violet), DHCP (secondary cyan), Used (success
    // green) and Reserved (warning yellow). Sky/indigo/fuchsia all
    // collide with the violet/cyan part of the palette.
    chip: "bg-pink-500/15 border-pink-500/30",
    text: "text-pink-400",
    icon: Waypoints,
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

export function NetworkIpMapModal({
  isOpen,
  onClose,
  network,
  interfaces,
  hosts,
  vips,
  clusters,
}: NetworkIpMapModalProps) {
  // Pre-compute cluster id → cluster name for fast lookup while rendering
  // every row. Cluster IDs are also fed directly to clusterColor() which
  // is pure (hash → palette), no need to cache it here.
  const clustersById = useMemo(
    () => new Map(clusters.map((c) => [c.id, c])),
    [clusters]
  );
  const [filter, setFilter] = useState<FilterMode>("all");
  const [search, setSearch] = useState("");
  // Defer search so typing fast doesn't re-render the whole list on every key
  const deferredSearch = useDeferredValue(search);

  const parsed = useMemo(
    () => parseSubnet(network.subnet),
    [network.subnet]
  );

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
    for (const iface of networkInterfaces) m.set(iface.ip, iface);
    return m;
  }, [networkInterfaces]);

  const vipsByIp = useMemo(() => {
    const m = new Map<string, Vip>();
    for (const v of networkVips) m.set(v.ip, v);
    return m;
  }, [networkVips]);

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

  // -------------------------------------------------------------------------
  //  Build all IP rows
  // -------------------------------------------------------------------------
  const allRows = useMemo<IpRow[]>(() => {
    if (!parsed) return [];

    const rows: IpRow[] = [];

    const buildRow = (ipInt: number): IpRow => {
      const ip = intToIp(ipInt);
      const iface = interfacesByIp.get(ip);
      const vip = vipsByIp.get(ip);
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
        host,
      };
    };

    if (!tooLarge) {
      for (let i = parsed.startInt; i <= parsed.endInt; i++) {
        rows.push(buildRow(i));
      }
      return rows;
    }

    // For huge subnets, only emit "interesting" rows: reserved + gateway +
    // dhcp boundaries + every used IP. We keep the list ordered by IP int.
    const interesting = new Set<number>();
    if (parsed.hasNetworkAddress) interesting.add(parsed.startInt);
    if (parsed.hasBroadcastAddress) interesting.add(parsed.endInt);
    if (gatewayInt !== null) interesting.add(gatewayInt);
    if (dhcpStartInt !== null) interesting.add(dhcpStartInt);
    if (dhcpEndInt !== null) interesting.add(dhcpEndInt);
    for (const iface of networkInterfaces) {
      const n = ipToInt(iface.ip);
      if (!Number.isNaN(n)) interesting.add(n);
    }
    for (const v of networkVips) {
      const n = ipToInt(v.ip);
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
    hostsById,
    dhcpStartInt,
    dhcpEndInt,
    gatewayInt,
    tooLarge,
  ]);

  // -------------------------------------------------------------------------
  //  Stats
  // -------------------------------------------------------------------------
  const stats = useMemo(() => {
    if (!parsed)
      return { total: 0, used: 0, vips: 0, dhcp: 0, free: 0, reserved: 0, gateway: 0 };
    const used = networkInterfaces.length;
    const vipsCount = networkVips.length;
    const reserved =
      (parsed.hasNetworkAddress ? 1 : 0) +
      (parsed.hasBroadcastAddress ? 1 : 0);
    const gateway = gatewayInt !== null ? 1 : 0;
    const dhcpRange =
      dhcpStartInt !== null && dhcpEndInt !== null
        ? Math.max(0, dhcpEndInt - dhcpStartInt + 1)
        : 0;
    // free = total - used - reserved - (gateway if not used) - dhcp pool not
    // overlapping any of the above (but DHCP slots are still "free" until
    // assigned, so we don't subtract them from free; they're a *planning*
    // overlay).
    const freeApprox = Math.max(
      0,
      parsed.totalIps - used - vipsCount - reserved - (gateway ? 1 : 0)
    );
    return {
      total: parsed.totalIps,
      used,
      vips: vipsCount,
      dhcp: dhcpRange,
      free: freeApprox,
      reserved,
      gateway,
    };
  }, [
    parsed,
    networkInterfaces.length,
    networkVips.length,
    gatewayInt,
    dhcpStartInt,
    dhcpEndInt,
  ]);

  // -------------------------------------------------------------------------
  //  Filtered rows
  // -------------------------------------------------------------------------
  const visibleRows = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return allRows.filter((row) => {
      // Filter chips
      switch (filter) {
        case "used":
          // "Used" = everything that has a defined purpose: assigned
          // interfaces, VIPs, gateway, network/broadcast reserved
          // addresses. Excludes free addresses and unassigned slots in
          // the DHCP pool.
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
      <Modal
        isOpen={isOpen}
        onOpenChange={(o) => {
          if (!o) onClose();
        }}
        backdrop="blur"
        size="md"
        placement="center"
        classNames={{
          base: "!rounded-3xl bg-content1/95 border border-foreground/[0.08]",
          backdrop: "bg-background/70 backdrop-blur-md",
        }}
      >
        <ModalContent>
          <ModalHeader>Invalid subnet</ModalHeader>
          <ModalBody>
            <p className="text-sm text-default-500">
              Could not parse{" "}
              <span className="font-mono">{network.subnet}</span> as a valid
              IPv4 CIDR.
            </p>
          </ModalBody>
          <ModalFooter>
            <Button variant="light" onPress={onClose} className="!rounded-2xl">
              Close
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    );
  }

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      backdrop="blur"
      size="5xl"
      placement="center"
      scrollBehavior="inside"
      classNames={{
        base: "sm:!rounded-3xl bg-content1/95 border border-foreground/[0.08] h-dvh sm:h-[85vh] !max-h-dvh sm:!max-h-[85vh] !m-0 sm:my-0 !rounded-none sm:!max-w-[min(96vw,1600px)]",
        wrapper: "items-stretch sm:items-center !p-0 sm:p-4",
        backdrop: "bg-background/70 backdrop-blur-md",
        header: "border-b border-foreground/[0.06] shrink-0",
        body: "flex flex-col min-h-0 overflow-hidden",
        footer: "border-t border-foreground/[0.06] shrink-0",
        closeButton: "hover:bg-foreground/[0.06]",
      }}
    >
      <ModalContent>
        {(close) => (
          <>
            <ModalHeader className="flex flex-col gap-2 pb-4">
              <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
                IP map
              </span>
              <div className="flex items-baseline gap-3 flex-wrap">
                <span className="text-xl font-semibold tracking-tight font-mono leading-tight">
                  {network.subnet}
                </span>
                {network.vlan != null && (
                  <Chip
                    size="sm"
                    variant="flat"
                    classNames={{
                      base: "h-6 bg-primary/15 border border-primary/30",
                      content:
                        "text-[10px] font-mono uppercase tracking-wider px-1.5 text-primary-300",
                    }}
                  >
                    VLAN {network.vlan}
                  </Chip>
                )}
              </div>

              {/* Stats strip */}
              <div className="flex flex-wrap gap-2 pt-2">
                <StatChip
                  label="Total"
                  value={stats.total}
                  tone="default"
                />
                <StatChip
                  label="Used"
                  value={stats.used}
                  tone="success"
                />
                {stats.vips > 0 && (
                  <StatChip label="VIPs" value={stats.vips} tone="pink" />
                )}
                {stats.gateway > 0 && (
                  <StatChip
                    label="Gateway"
                    value={1}
                    tone="primary"
                  />
                )}
                {stats.dhcp > 0 && (
                  <StatChip
                    label="DHCP pool"
                    value={stats.dhcp}
                    tone="secondary"
                  />
                )}
                {stats.reserved > 0 && (
                  <StatChip
                    label="Reserved"
                    value={stats.reserved}
                    tone="warning"
                  />
                )}
                <StatChip label="Free" value={stats.free} tone="default" />
              </div>
            </ModalHeader>

            <ModalBody className="py-4 gap-3">
              {/* Toolbar */}
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Input
                  aria-label="Search IPs"
                  placeholder="Search IP, hostname, interface, MAC…"
                  value={search}
                  onValueChange={setSearch}
                  startContent={
                    <Search size={14} className="text-default-400" />
                  }
                  variant="bordered"
                  radius="md"
                  classNames={inputClassNames}
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  isClearable
                  onClear={() => setSearch("")}
                  className="basis-full sm:basis-0 sm:flex-1 sm:min-w-[220px]"
                />
                <FilterPills value={filter} onChange={setFilter} />
              </div>

              {tooLarge && (
                <div className="rounded-2xl bg-warning/10 border border-warning/25 px-4 py-2.5 text-xs text-warning leading-relaxed shrink-0">
                  This subnet is large ({stats.total.toLocaleString()} IPs).
                  Showing only used, gateway, DHCP boundaries and reserved
                  addresses. Switch to a smaller subnet to see every IP.
                </div>
              )}

              {/* Table — flex-1 fills remaining space, internal scroll only */}
              <div className="rounded-2xl border border-foreground/[0.06] bg-foreground/[0.02] overflow-hidden flex-1 min-h-0">
                <div className="h-full overflow-auto overscroll-contain">
                  {/* Mobile: compact card list */}
                  <ul className="md:hidden divide-y divide-foreground/[0.05]">
                    {visibleRows.length === 0 ? (
                      <li className="py-10 text-center text-sm text-default-500">
                        No IPs match these filters.
                      </li>
                    ) : (
                      visibleRows.map((row) => {
                        const meta = statusMeta[row.status];
                        const Icon = meta.icon;
                        const HostIcon = hostKindIcon(row.host?.kind);
                        const flagGateway =
                          row.status !== "gateway" && row.isGateway;
                        const flagDhcp =
                          row.status !== "dhcp" && row.isDhcp;
                        const flagTagged = !!row.iface?.tagged;
                        const description =
                          row.host?.description?.trim() ||
                          row.vip?.description?.trim();
                        const mac = row.iface?.mac ?? row.vip?.mac;
                        const clusterId =
                          row.host?.cluster_id ?? row.vip?.cluster_id ?? null;
                        const mobileCluster = clusterId
                          ? clustersById.get(clusterId)
                          : undefined;
                        const mobileClusterColor = mobileCluster
                          ? clusterColor(mobileCluster.id)
                          : null;

                        return (
                          <li
                            key={row.ipInt}
                            className="px-3 py-2.5 flex flex-col gap-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-foreground tabular-nums text-sm">
                                {row.ip}
                              </span>
                              <Chip
                                size="sm"
                                variant="flat"
                                startContent={
                                  <Icon size={10} className="ml-1" />
                                }
                                classNames={{
                                  base: `h-5 border ${meta.chip} shrink-0`,
                                  content: `text-[9px] uppercase tracking-wider px-1.5 font-medium ${meta.text}`,
                                }}
                              >
                                {meta.label}
                              </Chip>
                            </div>
                            {(row.host || row.vip || row.iface) && (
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
                                {row.iface && (
                                  <span className="inline-flex items-center gap-1 min-w-0">
                                    <Cable
                                      size={11}
                                      className="text-default-400 shrink-0"
                                    />
                                    <span className="font-mono truncate">
                                      {row.iface.name}
                                    </span>
                                  </span>
                                )}
                              </div>
                            )}
                            {mac && (
                              <div className="text-[10px] text-default-500 font-mono uppercase tracking-wider leading-snug">
                                {mac}
                              </div>
                            )}
                            {description && (
                              <div className="text-[11px] text-default-500 line-clamp-2 leading-snug">
                                {description}
                              </div>
                            )}
                            {(flagGateway ||
                              flagDhcp ||
                              flagTagged ||
                              mobileCluster) && (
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
                                {flagGateway && (
                                  <DetailFlag label="Gateway" tone="primary" />
                                )}
                                {flagDhcp && (
                                  <DetailFlag label="DHCP" tone="secondary" />
                                )}
                                {flagTagged && (
                                  <DetailFlag label="Tagged" tone="warning" />
                                )}
                              </div>
                            )}
                          </li>
                        );
                      })
                    )}
                  </ul>

                  {/* Desktop: plain HTML table — much faster than HeroUI Table
                      with hundreds of rows, since it avoids the React Aria
                      collection system. We re-create the same look via
                      Tailwind. */}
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
            </ModalBody>

            <ModalFooter className="pt-4">
              <Button
                variant="light"
                className="!rounded-2xl"
                onPress={close}
              >
                Close
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
//  Sub-components
// ---------------------------------------------------------------------------

interface StatChipProps {
  label: string;
  value: number;
  tone: "default" | "primary" | "secondary" | "success" | "warning" | "pink";
}

function StatChip({ label, value, tone }: StatChipProps) {
  const toneClass = {
    default: "bg-foreground/[0.04] border-foreground/[0.08] text-default-400",
    primary: "bg-primary/10 border-primary/25 text-primary-300",
    secondary: "bg-secondary/10 border-secondary/25 text-secondary",
    success: "bg-success/10 border-success/25 text-success",
    warning: "bg-warning/10 border-warning/25 text-warning",
    pink: "bg-pink-500/10 border-pink-500/25 text-pink-400",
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

// Helper: small flag badge inside the "Details" column.
function DetailFlag({
  label,
  tone,
}: {
  label: string;
  tone: "primary" | "secondary" | "warning";
}) {
  const toneClass = {
    primary: "bg-primary/10 border-primary/25 text-primary-300",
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

// Memoized row: when the search/filter narrows the list, untouched rows skip
// re-rendering completely. Biggest win when typing in the search box.
const IpMapRow = memo(function IpMapRow({
  row,
  clustersById,
}: {
  row: IpRow;
  clustersById: Map<string, Cluster>;
}) {
  const meta = statusMeta[row.status];
  const Icon = meta.icon;
  const HostIcon = hostKindIcon(row.host?.kind);

  // Overlap flags worth surfacing in the Details column.
  // We deliberately drop the "Network/Broadcast address (reserved)" notes:
  // the Status chip already conveys that.
  const flagGateway = row.status !== "gateway" && row.isGateway;
  const flagDhcp = row.status !== "dhcp" && row.isDhcp;
  const flagTagged = !!row.iface?.tagged;
  // Pick the description shown in the Details column: prefer host, fall
  // back to vip description so VIPs surface meaningful text too.
  const description =
    row.host?.description?.trim() || row.vip?.description?.trim();
  const hasAnyDetail = !!description || flagGateway || flagDhcp || flagTagged;
  // Hostname rendered in the "Host" column: a VIP isn't really a host but
  // visually it still occupies one — show its hostname with the Waypoints
  // icon so the column means "what owns this IP".
  const ownerName = row.host?.hostname || row.vip?.hostname;
  const ownerIcon = row.vip ? Waypoints : HostIcon;
  // Cluster column: hosts and vips can both carry a cluster_id; resolve it
  // to the cluster name and pick a hashed border colour so the same cluster
  // looks the same colour in every row.
  const clusterId = row.host?.cluster_id ?? row.vip?.cluster_id ?? null;
  const cluster = clusterId ? clustersById.get(clusterId) : undefined;

  return (
    <tr className="border-b border-foreground/[0.04]">
      <td className="py-2.5 px-3 pl-5">
        <span className="font-mono text-foreground tabular-nums">{row.ip}</span>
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
                style={{ borderColor: color.borderColor, color: color.color }}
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
            <span className="font-mono text-xs truncate">{row.iface.name}</span>
          </div>
        ) : (
          <span className="text-default-400/60 italic text-xs">—</span>
        )}
      </td>
      <td className="py-2.5 px-3">
        {row.iface?.mac || row.vip?.mac ? (
          <span className="font-mono text-xs text-default-500 uppercase tracking-wider tabular-nums">
            {row.iface?.mac ?? row.vip?.mac}
          </span>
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
                {flagGateway && <DetailFlag label="Gateway" tone="primary" />}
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
