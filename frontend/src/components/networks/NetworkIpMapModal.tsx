import { useMemo, useState } from "react";
import {
  Button,
  Chip,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Table,
  TableBody,
  TableCell,
  TableColumn,
  TableHeader,
  TableRow,
} from "@heroui/react";
import {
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

import { Host, Interface, Network } from "@/api/schemas";
import { intToIp, ipToInt, parseSubnet } from "@/lib/subnet";

interface NetworkIpMapModalProps {
  isOpen: boolean;
  onClose: () => void;
  network: Network;
  interfaces: Interface[];
  hosts: Host[];
}

type IpStatus =
  | "network"
  | "broadcast"
  | "gateway"
  | "used"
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
}: NetworkIpMapModalProps) {
  const [filter, setFilter] = useState<FilterMode>("all");
  const [search, setSearch] = useState("");

  const parsed = useMemo(
    () => parseSubnet(network.subnet),
    [network.subnet]
  );

  const networkInterfaces = useMemo(
    () => interfaces.filter((i) => i.network_id === network.id),
    [interfaces, network.id]
  );

  const interfacesByIp = useMemo(() => {
    const m = new Map<string, Interface>();
    for (const iface of networkInterfaces) m.set(iface.ip, iface);
    return m;
  }, [networkInterfaces]);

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

    const sorted = Array.from(interesting)
      .filter((n) => n >= parsed.startInt && n <= parsed.endInt)
      .sort((a, b) => a - b);

    for (const ipInt of sorted) rows.push(buildRow(ipInt));
    return rows;
  }, [
    parsed,
    interfacesByIp,
    networkInterfaces,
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
      return { total: 0, used: 0, dhcp: 0, free: 0, reserved: 0, gateway: 0 };
    const used = networkInterfaces.length;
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
      parsed.totalIps - used - reserved - (gateway ? 1 : 0)
    );
    return {
      total: parsed.totalIps,
      used,
      dhcp: dhcpRange,
      free: freeApprox,
      reserved,
      gateway,
    };
  }, [parsed, networkInterfaces.length, gatewayInt, dhcpStartInt, dhcpEndInt]);

  // -------------------------------------------------------------------------
  //  Filtered rows
  // -------------------------------------------------------------------------
  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allRows.filter((row) => {
      // Filter chips
      switch (filter) {
        case "used":
          if (row.status !== "used") return false;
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
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [allRows, filter, search]);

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
                        const isVirtual = row.host?.virtual;
                        const notes: string[] = [];
                        if (row.status !== "gateway" && row.isGateway)
                          notes.push("Default gateway");
                        if (row.status !== "dhcp" && row.isDhcp)
                          notes.push("In DHCP pool");
                        if (row.iface?.tagged) notes.push("Tagged");
                        if (row.status === "network")
                          notes.push("Network address");
                        if (row.status === "broadcast")
                          notes.push("Broadcast address");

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
                            {(row.host || row.iface) && (
                              <div className="flex items-center gap-2 text-[11px] text-default-500 min-w-0">
                                {row.host && (
                                  <span className="inline-flex items-center gap-1 min-w-0">
                                    {isVirtual ? (
                                      <Cpu
                                        size={11}
                                        className="text-default-400 shrink-0"
                                      />
                                    ) : (
                                      <HardDrive
                                        size={11}
                                        className="text-default-400 shrink-0"
                                      />
                                    )}
                                    <span className="font-mono truncate text-foreground/80">
                                      {row.host.hostname}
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
                            {row.iface?.mac && (
                              <div className="text-[10px] text-default-500 font-mono uppercase tracking-wider leading-snug">
                                {row.iface.mac}
                              </div>
                            )}
                            {notes.length > 0 && (
                              <div className="text-[10px] text-default-500 leading-snug">
                                {notes.join(" · ")}
                              </div>
                            )}
                          </li>
                        );
                      })
                    )}
                  </ul>

                  {/* Desktop: full table */}
                  <div className="hidden md:block">
                    <Table
                      aria-label="IP map"
                      removeWrapper
                      classNames={{
                        base: "min-w-full",
                        table: "min-w-full",
                        thead:
                          "[&>tr]:first:!shadow-none [&>tr]:!rounded-none",
                        th: "sticky top-0 z-20 h-10 bg-content2 text-[10px] uppercase tracking-[0.18em] font-medium text-default-400 border-b border-foreground/[0.08] first:pl-5 last:pr-5 px-3 shadow-[0_1px_0_0_rgba(255,255,255,0.04)]",
                        td: "py-2.5 px-3 first:pl-5 last:pr-5 text-sm border-b border-foreground/[0.04]",
                        tr: "data-[odd=true]:bg-transparent",
                      }}
                    >
                      <TableHeader>
                        <TableColumn key="ip">IP</TableColumn>
                        <TableColumn key="status">Status</TableColumn>
                        <TableColumn key="host">Host</TableColumn>
                        <TableColumn key="iface">Interface</TableColumn>
                        <TableColumn key="mac">MAC address</TableColumn>
                        <TableColumn key="notes">Notes</TableColumn>
                      </TableHeader>
                      <TableBody
                        items={visibleRows}
                        emptyContent={
                          <div className="py-10 text-center text-sm text-default-500">
                            No IPs match these filters.
                          </div>
                        }
                      >
                        {(row) => {
                          const meta = statusMeta[row.status];
                          const Icon = meta.icon;
                          const isVirtual = row.host?.virtual;

                          // Notes
                          const notes: string[] = [];
                          if (
                            row.status !== "gateway" &&
                            row.isGateway
                          ) {
                            notes.push("Default gateway");
                          }
                          if (row.status !== "dhcp" && row.isDhcp) {
                            notes.push("In DHCP pool");
                          }
                          if (row.iface?.tagged) {
                            notes.push("Tagged (VLAN)");
                          }
                          if (row.status === "network") {
                            notes.push("Network address (reserved)");
                          }
                          if (row.status === "broadcast") {
                            notes.push("Broadcast address (reserved)");
                          }

                          return (
                            <TableRow key={row.ipInt}>
                              <TableCell>
                                <span className="font-mono text-foreground tabular-nums">
                                  {row.ip}
                                </span>
                              </TableCell>
                              <TableCell>
                                <Chip
                                  size="sm"
                                  variant="flat"
                                  startContent={
                                    <Icon size={10} className="ml-1" />
                                  }
                                  classNames={{
                                    base: `h-6 border ${meta.chip}`,
                                    content: `text-[10px] uppercase tracking-wider px-1.5 font-medium ${meta.text}`,
                                  }}
                                >
                                  {meta.label}
                                </Chip>
                              </TableCell>
                              <TableCell>
                                {row.host ? (
                                  <div className="flex items-center gap-2 min-w-0">
                                    {isVirtual ? (
                                      <Cpu
                                        size={12}
                                        className="text-default-400 shrink-0"
                                      />
                                    ) : (
                                      <HardDrive
                                        size={12}
                                        className="text-default-400 shrink-0"
                                      />
                                    )}
                                    <span className="font-mono text-xs truncate">
                                      {row.host.hostname}
                                    </span>
                                  </div>
                                ) : (
                                  <span className="text-default-400/60 italic text-xs">
                                    —
                                  </span>
                                )}
                              </TableCell>
                              <TableCell>
                                {row.iface ? (
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <Cable
                                      size={11}
                                      className="text-default-400 shrink-0"
                                    />
                                    <span className="font-mono text-xs truncate">
                                      {row.iface.name}
                                    </span>
                                  </div>
                                ) : (
                                  <span className="text-default-400/60 italic text-xs">
                                    —
                                  </span>
                                )}
                              </TableCell>
                              <TableCell>
                                {row.iface?.mac ? (
                                  <span className="font-mono text-xs text-default-500 uppercase tracking-wider tabular-nums">
                                    {row.iface.mac}
                                  </span>
                                ) : (
                                  <span className="text-default-400/60 italic text-xs">
                                    —
                                  </span>
                                )}
                              </TableCell>
                              <TableCell>
                                {notes.length > 0 ? (
                                  <span className="text-xs text-default-500">
                                    {notes.join(" · ")}
                                  </span>
                                ) : (
                                  <span className="text-default-400/40 text-xs">
                                    —
                                  </span>
                                )}
                              </TableCell>
                            </TableRow>
                          );
                        }}
                      </TableBody>
                    </Table>
                  </div>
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
  tone: "default" | "primary" | "secondary" | "success" | "warning";
}

function StatChip({ label, value, tone }: StatChipProps) {
  const toneClass = {
    default: "bg-foreground/[0.04] border-foreground/[0.08] text-default-400",
    primary: "bg-primary/10 border-primary/25 text-primary-300",
    secondary: "bg-secondary/10 border-secondary/25 text-secondary",
    success: "bg-success/10 border-success/25 text-success",
    warning: "bg-warning/10 border-warning/25 text-warning",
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
