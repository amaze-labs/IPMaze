import { useMemo } from "react";
import { Chip, Table } from "@heroui/react";
import {
  Cpu,
  HardDrive,
  Network,
  Pencil,
  Server,
  Tag as TagIcon,
} from "lucide-react";

import { Cluster, Host, HostKind, Interface, Label } from "@/api/schemas";
import { CopyableChip } from "@/components/common/CopyableValue";
import { Tooltip } from "@/components/ui/Tooltip";
import { clusterColor } from "@/lib/clusterColor";
import { labelColor } from "@/lib/labelColor";

/**
 * Visual presentation per host kind:
 *   physical → grey, HardDrive icon
 *   virtual  → secondary (cyan), Cpu icon
 *
 * VIPs are NOT a host kind anymore — they have their own page.
 */
const KIND_PRESENTATION: Record<
  HostKind,
  { short: string; long: string; icon: typeof Cpu; base: string; content: string }
> = {
  physical: {
    short: "Phys",
    long: "Physical",
    icon: HardDrive,
    base: "h-6 bg-foreground/[0.06] border border-foreground/[0.10]",
    content:
      "text-[10px] font-mono uppercase tracking-wider px-1.5 text-default-400 font-medium",
  },
  virtual: {
    short: "VM",
    long: "Virtual",
    icon: Cpu,
    base: "h-6 bg-secondary/15 border border-secondary/30",
    content:
      "text-[10px] font-mono uppercase tracking-wider px-1.5 text-secondary font-medium",
  },
};

/**
 * What an interface with no IP is actually saying (#134). `dhcp` has an
 * address, just not one we own; `none` has none at all. Rendering both as the
 * same dash was the ambiguity the addressing field removed.
 */
const ipLessLabel = (iface: Interface) =>
  iface.addressing === "dhcp" ? "DHCP" : "—";

interface HostsTableProps {
  hosts: Host[];
  labels: Label[];
  interfaces: Interface[];
  clusters: Cluster[];
  /** Row click — opens the resource (usually navigates to detail page). */
  onOpen: (host: Host) => void;
  /** Pencil button click — opens the edit modal directly without
   *  routing through the detail page. */
  onEdit: (host: Host) => void;
}

// Only the first IP is shown inline; the rest collapse into a "+N" chip
// and the full list is revealed via tooltip on hover/focus. Keeps row
// height uniform regardless of how many interfaces a host has.
const MAX_VISIBLE_IPS = 1;

// HeroUI 2's `removeWrapper` look: no card, a tinted header strip and
// hairline row rules. Cells stay transparent so the row's hover tint shows.
const thClass =
  "h-11 bg-transparent rounded-none after:hidden text-[10px] uppercase tracking-[0.18em] font-medium text-default-400 border-b border-foreground/[0.06] first:pl-6 last:pr-6 px-4";
const tdClass =
  "bg-transparent rounded-none py-4 px-4 first:pl-6 last:pr-6 text-sm border-b border-foreground/[0.04]";

export function HostsTable({
  hosts,
  labels,
  interfaces,
  clusters,
  onOpen,
  onEdit,
}: HostsTableProps) {
  const labelsById = useMemo(
    () => new Map(labels.map((l) => [l.id, l])),
    [labels]
  );
  const clustersById = useMemo(
    () => new Map(clusters.map((c) => [c.id, c])),
    [clusters]
  );
  // host_id → Host map, used to resolve `parent_host_id` to the
  // parent host's hostname for display.
  const hostsById = useMemo(
    () => new Map(hosts.map((h) => [h.id, h])),
    [hosts]
  );

  /**
   * A VM's placement, read off the eligible node set (#133).
   *
   * `cluster` is the DERIVED hypervisor cluster — the one its nodes belong
   * to, never stored on the VM, which is why a VM can show its own
   * membership chip AND this one on the same row. `primary` is null when
   * the current node is unknown (HA), and that is rendered as "any of N"
   * rather than silently picking a node.
   */
  const placementOf = (host: Host) => {
    if (host.kind !== "virtual" || host.parent_host_ids.length === 0)
      return null;
    const nodes = host.parent_host_ids
      .map((id) => hostsById.get(id))
      .filter((h): h is Host => !!h);
    const clusterId = nodes[0]?.cluster_id ?? null;
    return {
      primary: host.parent_host_id
        ? hostsById.get(host.parent_host_id) ?? null
        : null,
      count: host.parent_host_ids.length,
      single: host.parent_host_ids.length === 1 ? nodes[0] ?? null : null,
      cluster: clusterId ? clustersById.get(clusterId) ?? null : null,
    };
  };

  const interfacesByHost = useMemo(() => {
    const map = new Map<string, Interface[]>();
    for (const iface of interfaces) {
      const list = map.get(iface.host_id);
      if (list) list.push(iface);
      else map.set(iface.host_id, [iface]);
    }
    for (const list of map.values()) {
      // IP-less interfaces sort last; among themselves they keep insertion
      // order (localeCompare on "" is stable enough here).
      list.sort((a, b) =>
        (a.ip ?? "").localeCompare(b.ip ?? "", undefined, { numeric: true })
      );
    }
    return map;
  }, [interfaces]);

  return (
    <div className="rounded-3xl border border-foreground/[0.06] bg-content1/40 backdrop-blur-xl overflow-hidden ring-inner-soft">
      {/* Mobile: card list */}
      <ul className="md:hidden divide-y divide-foreground/[0.05]">
        {hosts.map((host) => {
          const kind: HostKind = host.kind ?? "physical";
          const kp = KIND_PRESENTATION[kind];
          const KindIcon = kp.icon;
          const hostLabels = host.label_ids
            .map((id) => labelsById.get(id))
            .filter((l): l is Label => !!l)
            .sort((a, b) =>
              a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
            );
          const hostCluster = host.cluster_id
            ? clustersById.get(host.cluster_id)
            : null;
          const clusterColors = hostCluster
            ? clusterColor(hostCluster.id)
            : null;
          const placement = placementOf(host);
          const derived =
            placement?.cluster && placement.cluster.id !== host.cluster_id
              ? placement.cluster
              : null;
          const derivedColors = derived ? clusterColor(derived.id) : null;
          const hostInterfaces = interfacesByHost.get(host.id) ?? [];
          const visibleInterfaces = hostInterfaces.slice(0, MAX_VISIBLE_IPS);
          const hiddenCount = hostInterfaces.length - visibleInterfaces.length;

          return (
            <li key={host.id}>
              <button
                type="button"
                onClick={() => onOpen(host)}
                className="w-full text-left px-4 py-3.5 flex flex-col gap-2.5 hover:bg-foreground/[0.03] transition-colors"
              >
                {/* Top row: icon + hostname + type chip + edit button */}
                <div className="flex items-center gap-3 min-w-0">
                  <div className="relative shrink-0">
                    <div className="absolute inset-0 rounded-lg bg-gradient-primary blur-md opacity-40" />
                    <div className="relative w-9 h-9 rounded-lg bg-gradient-primary-vivid flex items-center justify-center text-white shadow-md shadow-primary/30 ring-inner-soft">
                      <Server size={15} strokeWidth={1.75} />
                    </div>
                  </div>
                  <span className="font-mono font-medium text-foreground truncate flex-1 text-sm">
                    {host.hostname}
                  </span>
                  <Chip
                    size="sm"
                    variant="soft"
                    className={`${kp.base} rounded-full shrink-0`}
                  >
                    <KindIcon size={10} className="ml-1" />
                    <Chip.Label className={kp.content}>{kp.short}</Chip.Label>
                  </Chip>
                  {/* Edit button — stop propagation so the row click
                      (open detail) doesn't fire when the user taps
                      this pencil. */}
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label="Edit host"
                    onClick={(e) => {
                      e.stopPropagation();
                      onEdit(host);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.stopPropagation();
                        e.preventDefault();
                        onEdit(host);
                      }
                    }}
                    className="inline-flex items-center justify-center w-7 h-7 rounded-full text-default-400 hover:text-foreground hover:bg-foreground/[0.06] transition-colors shrink-0"
                  >
                    <Pencil size={13} />
                  </span>
                </div>

                {/* Labels + cluster + parent host chip (border-only,
                    distinguishable from the filled label chips) */}
                {(hostLabels.length > 0 || hostCluster || placement) && (
                  <div className="flex flex-wrap gap-1.5 pl-12">
                    {hostCluster && clusterColors && (
                      <span
                        className="inline-flex items-center h-5 px-2 rounded-full border text-[9px] uppercase tracking-wider font-medium whitespace-nowrap"
                        style={{
                          borderColor: clusterColors.borderColor,
                          color: clusterColors.color,
                        }}
                      >
                        {hostCluster.name}
                      </span>
                    )}
                    {derived && derivedColors && (
                      <span
                        className="inline-flex items-center h-5 px-2 rounded-full border border-dashed text-[9px] uppercase tracking-wider font-medium whitespace-nowrap opacity-70"
                        style={{
                          borderColor: derivedColors.borderColor,
                          color: derivedColors.color,
                        }}
                      >
                        {derived.name}
                      </span>
                    )}
                    {placement && (
                      <Chip
                        size="sm"
                        variant="soft"
                        className={
                          "h-5 rounded-full bg-foreground/[0.04] border border-foreground/[0.10]" +
                          (placement.primary ? "" : " border-dashed")
                        }
                      >
                        <HardDrive size={10} className="ml-1" />
                        <Chip.Label
                          className={
                            "text-[9px] font-mono tracking-wider px-1.5 font-medium " +
                            (placement.primary
                              ? "text-default-500"
                              : "text-default-400")
                          }
                        >
                          {placement.primary?.hostname ??
                            placement.single?.hostname ??
                            `any of ${placement.count}`}
                        </Chip.Label>
                      </Chip>
                    )}
                    {hostLabels.map((l) => {
                      const c = labelColor(l.id);
                      return (
                        <span
                          key={l.id}
                          className="inline-flex items-center gap-1 h-5 px-2 rounded-full border text-[9px] uppercase tracking-wider font-medium whitespace-nowrap"
                          style={{ borderColor: c.borderColor, color: c.color }}
                        >
                          <TagIcon size={10} />
                          {l.name}
                        </span>
                      );
                    })}
                  </div>
                )}

                {/* IPs — first one shown inline, rest collapse into a
                    "+N" chip. Tooltip reveals the full list on hover /
                    focus / tap. tabIndex on the wrapper makes the
                    tooltip reachable via keyboard without stealing the
                    row click (the parent <button> still handles row
                    activation; the tooltip wrapper just exposes a
                    focus stop for the hidden IPs). */}
                {hostInterfaces.length > 0 ? (
                  <Tooltip
                    contentClassName="px-3 py-2"
                    content={
                      <div className="flex flex-col gap-1.5 min-w-[180px]">
                        <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium pb-1 border-b border-foreground/[0.06]">
                          Interfaces · {hostInterfaces.length}
                        </span>
                        {hostInterfaces.map((iface) => (
                          <div
                            key={iface.id}
                            className="flex items-center justify-between gap-3 text-xs"
                          >
                            <span className="font-mono text-default-500">
                              {iface.name}
                            </span>
                            <span className="font-mono text-foreground">
                              {iface.ip || ipLessLabel(iface)}
                            </span>
                          </div>
                        ))}
                      </div>
                    }
                  >
                    <div
                      tabIndex={hiddenCount > 0 ? 0 : -1}
                      aria-label={
                        hiddenCount > 0
                          ? `${hostInterfaces.length} interfaces — see tooltip for full list`
                          : undefined
                      }
                      onClick={(e) => e.stopPropagation()}
                      className="flex flex-nowrap items-center gap-1.5 pl-12 outline-none focus-visible:ring-1 focus-visible:ring-primary/40 rounded-md"
                    >
                      {visibleInterfaces.map((iface) =>
                        iface.ip ? (
                          <CopyableChip
                            key={iface.id}
                            value={iface.ip}
                            kind="IP"
                            startContent={
                              <Network size={10} className="ml-1" />
                            }
                            classNames={{
                              base: "h-5 shrink-0 bg-foreground/[0.04] border border-foreground/[0.08]",
                              content:
                                "text-[9px] font-mono tracking-wider px-1.5 text-default-500 font-medium whitespace-nowrap",
                            }}
                          />
                        ) : (
                          <Chip
                            key={iface.id}
                            size="sm"
                            variant="soft"
                            className="h-5 rounded-full shrink-0 bg-foreground/[0.04] border border-foreground/[0.08]"
                          >
                            <Network size={10} className="ml-1" />
                            <Chip.Label className="text-[9px] font-mono tracking-wider px-1.5 text-default-500 font-medium whitespace-nowrap">
                              {ipLessLabel(iface)}
                            </Chip.Label>
                          </Chip>
                        )
                      )}
                      {hiddenCount > 0 && (
                        <Chip
                          size="sm"
                          variant="soft"
                          className="h-5 rounded-full shrink-0 bg-foreground/[0.04] border border-foreground/[0.08]"
                        >
                          <Chip.Label className="text-[9px] font-mono tracking-wider px-2 text-default-400 font-medium">+{hiddenCount}</Chip.Label>
                        </Chip>
                      )}
                    </div>
                  </Tooltip>
                ) : (
                  <span className="pl-12 text-default-400/60 italic text-[11px]">
                    No interfaces
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>

      {/* Desktop: full table */}
      <div className="hidden md:block">
        <Table variant="secondary" className="min-w-full">
          <Table.ScrollContainer>
            <Table.Content
              aria-label="Hosts"
              className="min-w-full"
              onRowAction={(key) => {
                const host = hosts.find((h) => h.id === String(key));
                if (host) onOpen(host);
              }}
            >
              <Table.Header className="[&>tr]:bg-foreground/[0.03]">
                <Table.Column id="hostname" isRowHeader className={thClass}>Hostname</Table.Column>
                <Table.Column id="type" className={thClass}>Type</Table.Column>
                <Table.Column id="cluster" className={thClass}>Cluster</Table.Column>
                <Table.Column id="parent" className={thClass}>Parent host</Table.Column>
                <Table.Column id="label" className={thClass}>Labels</Table.Column>
                <Table.Column id="ips" className={thClass}>IP addresses</Table.Column>
                <Table.Column id="actions" className={`${thClass} text-end`}>
                  <span className="sr-only">Actions</span>
                </Table.Column>
              </Table.Header>
              <Table.Body>
                {hosts.map((host) => {
                  const kind: HostKind = host.kind ?? "physical";
                  const kp = KIND_PRESENTATION[kind];
                  const KindIcon = kp.icon;
                  const hostLabels = host.label_ids
                    .map((id) => labelsById.get(id))
                    .filter((l): l is Label => !!l)
                    .sort((a, b) =>
                      a.name.localeCompare(b.name, undefined, {
                        sensitivity: "base",
                      })
                    );
                  const hostCluster = host.cluster_id
                    ? clustersById.get(host.cluster_id)
                    : null;
                  const clusterColors = hostCluster
                    ? clusterColor(hostCluster.id)
                    : null;
                  const placement = placementOf(host);
                  const derived =
                    placement?.cluster && placement.cluster.id !== host.cluster_id
                      ? placement.cluster
                      : null;
                  const derivedColors = derived ? clusterColor(derived.id) : null;

                  const hostInterfaces = interfacesByHost.get(host.id) ?? [];
                  const visibleInterfaces = hostInterfaces.slice(0, MAX_VISIBLE_IPS);
                  const hiddenCount =
                    hostInterfaces.length - visibleInterfaces.length;

                  return (
                    <Table.Row
                      key={host.id}
                      id={host.id}
                      className="cursor-pointer transition-colors hover:bg-foreground/[0.03] data-[hovered=true]:bg-foreground/[0.03]"
                    >
                      <Table.Cell className={tdClass}>
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="relative shrink-0">
                            <div className="absolute inset-0 rounded-lg bg-gradient-primary blur-md opacity-40" />
                            <div className="relative w-8 h-8 rounded-lg bg-gradient-primary-vivid flex items-center justify-center text-white shadow-md shadow-primary/30 ring-inner-soft">
                              <Server size={14} strokeWidth={1.75} />
                            </div>
                          </div>
                          <span className="font-mono font-medium text-foreground truncate">
                            {host.hostname}
                          </span>
                        </div>
                      </Table.Cell>

                      <Table.Cell className={tdClass}>
                        <Chip
                          size="sm"
                          variant="soft"
                          className={`${kp.base} rounded-full`}
                        >
                          <KindIcon size={10} className="ml-1" />
                          <Chip.Label className={kp.content}>{kp.long}</Chip.Label>
                        </Chip>
                      </Table.Cell>

                      <Table.Cell className={tdClass}>
                        {hostCluster || derived ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {hostCluster && clusterColors && (
                              <span
                                className="inline-flex items-center h-6 px-2 rounded-full border text-[10px] uppercase tracking-wider font-medium whitespace-nowrap"
                                style={{
                                  borderColor: clusterColors.borderColor,
                                  color: clusterColors.color,
                                }}
                              >
                                {hostCluster.name}
                              </span>
                            )}
                            {/* Derived hypervisor cluster: dashed, so membership
                                ("runs this") stays visually distinct from
                                placement ("runs on this"). */}
                            {derived && derivedColors && (
                              <Tooltip
                                content={`Runs on nodes of ${derived.name}`}
                                delay={200}
                              >
                                <span
                                  className="inline-flex items-center h-6 px-2 rounded-full border border-dashed text-[10px] uppercase tracking-wider font-medium whitespace-nowrap opacity-70"
                                  style={{
                                    borderColor: derivedColors.borderColor,
                                    color: derivedColors.color,
                                  }}
                                >
                                  {derived.name}
                                </span>
                              </Tooltip>
                            )}
                          </div>
                        ) : (
                          <span className="text-default-400/50 italic font-sans text-xs">
                            N/A
                          </span>
                        )}
                      </Table.Cell>

                      <Table.Cell className={tdClass}>
                        {placement ? (
                          <Tooltip
                            content={
                              placement.primary
                                ? "Current node"
                                : `Eligible on ${placement.count} node${
                                    placement.count > 1 ? "s" : ""
                                  }; current node unknown`
                            }
                            delay={200}
                          >
                            <Chip
                              size="sm"
                              variant="soft"
                              className={
                                "h-6 rounded-full bg-foreground/[0.04] border border-foreground/[0.10]" +
                                (placement.primary ? "" : " border-dashed")
                              }
                            >
                              <HardDrive size={10} className="ml-1" />
                              <Chip.Label
                                className={
                                  "text-[10px] font-mono tracking-wider px-1.5 font-medium " +
                                  (placement.primary
                                    ? "text-default-500"
                                    : "text-default-400")
                                }
                              >
                                {placement.primary?.hostname ??
                                  placement.single?.hostname ??
                                  `any of ${placement.count}`}
                              </Chip.Label>
                            </Chip>
                          </Tooltip>
                        ) : (
                          <span className="text-default-400/50 italic font-sans text-xs">
                            —
                          </span>
                        )}
                      </Table.Cell>

                      <Table.Cell className={tdClass}>
                        {hostLabels.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5">
                            {hostLabels.map((l) => {
                              const c = labelColor(l.id);
                              return (
                                <span
                                  key={l.id}
                                  className="inline-flex items-center gap-1 h-6 px-2 rounded-full border text-[10px] uppercase tracking-wider font-medium whitespace-nowrap"
                                  style={{ borderColor: c.borderColor, color: c.color }}
                                >
                                  <TagIcon size={10} />
                                  {l.name}
                                </span>
                              );
                            })}
                          </div>
                        ) : (
                          <span className="text-default-400/60 italic text-xs">
                            —
                          </span>
                        )}
                      </Table.Cell>

                      <Table.Cell className={tdClass}>
                        {hostInterfaces.length > 0 ? (
                          <Tooltip
                            contentClassName="px-3 py-2"
                            content={
                              <div className="flex flex-col gap-1.5 min-w-[180px]">
                                <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium pb-1 border-b border-foreground/[0.06]">
                                  Interfaces · {hostInterfaces.length}
                                </span>
                                {hostInterfaces.map((iface) => (
                                  <div
                                    key={iface.id}
                                    className="flex items-center justify-between gap-3 text-xs"
                                  >
                                    <span className="font-mono text-default-500">
                                      {iface.name}
                                    </span>
                                    <span className="font-mono text-foreground">
                                      {iface.ip || ipLessLabel(iface)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            }
                          >
                            <div
                              tabIndex={hiddenCount > 0 ? 0 : -1}
                              aria-label={
                                hiddenCount > 0
                                  ? `${hostInterfaces.length} interfaces — see tooltip for full list`
                                  : undefined
                              }
                              onClick={(e) => e.stopPropagation()}
                              className="flex flex-nowrap items-center gap-1.5 outline-none focus-visible:ring-1 focus-visible:ring-primary/40 rounded-md"
                            >
                              {visibleInterfaces.map((iface) =>
                                iface.ip ? (
                                  <CopyableChip
                                    key={iface.id}
                                    value={iface.ip}
                                    kind="IP"
                                    startContent={
                                      <Network size={10} className="ml-1" />
                                    }
                                    classNames={{
                                      base: "h-6 shrink-0 bg-foreground/[0.04] border border-foreground/[0.08]",
                                      content:
                                        "text-[10px] font-mono tracking-wider px-1.5 text-default-500 font-medium whitespace-nowrap",
                                    }}
                                  />
                                ) : (
                                  <Chip
                                    key={iface.id}
                                    size="sm"
                                    variant="soft"
                                    className="h-6 rounded-full shrink-0 bg-foreground/[0.04] border border-foreground/[0.08]"
                                  >
                                    <Network size={10} className="ml-1" />
                                    <Chip.Label className="text-[10px] font-mono tracking-wider px-1.5 text-default-500 font-medium whitespace-nowrap">
                                      {ipLessLabel(iface)}
                                    </Chip.Label>
                                  </Chip>
                                )
                              )}
                              {hiddenCount > 0 && (
                                <Chip
                                  size="sm"
                                  variant="soft"
                                  className="h-6 rounded-full shrink-0 bg-foreground/[0.04] border border-foreground/[0.08]"
                                >
                                  <Chip.Label className="text-[10px] font-mono tracking-wider px-2 text-default-400 font-medium">+{hiddenCount}</Chip.Label>
                                </Chip>
                              )}
                            </div>
                          </Tooltip>
                        ) : (
                          <span className="text-default-400/60 italic text-xs">
                            —
                          </span>
                        )}
                      </Table.Cell>

                      <Table.Cell className={tdClass}>
                        {/* Inline edit shortcut. The row already has its
                            own click handler (open detail); stop propagation
                            so clicking this pencil doesn't also navigate. */}
                        <span
                          role="button"
                          tabIndex={0}
                          aria-label="Edit host"
                          onClick={(e) => {
                            e.stopPropagation();
                            onEdit(host);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.stopPropagation();
                              e.preventDefault();
                              onEdit(host);
                            }
                          }}
                          className="inline-flex items-center justify-center w-8 h-8 rounded-full text-default-400 hover:text-foreground hover:bg-foreground/[0.06] transition-colors"
                        >
                          <Pencil size={14} />
                        </span>
                      </Table.Cell>
                    </Table.Row>
                  );
                })}
              </Table.Body>
            </Table.Content>
          </Table.ScrollContainer>
        </Table>
      </div>
    </div>
  );
}
