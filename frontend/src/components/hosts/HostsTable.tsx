import { useMemo } from "react";
import {
  Chip,
  Table,
  TableBody,
  TableCell,
  TableColumn,
  TableHeader,
  TableRow,
  Tooltip,
} from "@heroui/react";
import { Cpu, HardDrive, Network, Server, Tag as TagIcon } from "lucide-react";

import { Host, Interface, Label } from "@/api/schemas";
import { UuidChip } from "@/components/common/UuidChip";

interface HostsTableProps {
  hosts: Host[];
  labels: Label[];
  interfaces: Interface[];
  onEdit: (host: Host) => void;
}

const MAX_VISIBLE_IPS = 3;

export function HostsTable({
  hosts,
  labels,
  interfaces,
  onEdit,
}: HostsTableProps) {
  const labelsById = useMemo(
    () => new Map(labels.map((l) => [l.id, l])),
    [labels]
  );

  const interfacesByHost = useMemo(() => {
    const map = new Map<string, Interface[]>();
    for (const iface of interfaces) {
      const list = map.get(iface.host_id);
      if (list) list.push(iface);
      else map.set(iface.host_id, [iface]);
    }
    for (const list of map.values()) {
      list.sort((a, b) =>
        a.ip.localeCompare(b.ip, undefined, { numeric: true })
      );
    }
    return map;
  }, [interfaces]);

  return (
    <div className="rounded-3xl border border-foreground/[0.06] bg-content1/40 backdrop-blur-xl overflow-hidden ring-inner-soft">
      {/* Mobile: card list */}
      <ul className="md:hidden divide-y divide-foreground/[0.05]">
        {hosts.map((host) => {
          const isVirtual = !!host.virtual;
          const hostLabels = host.label_ids
            .map((id) => labelsById.get(id))
            .filter((l): l is Label => !!l)
            .sort((a, b) =>
              a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
            );
          const hostInterfaces = interfacesByHost.get(host.id) ?? [];
          const visibleInterfaces = hostInterfaces.slice(0, MAX_VISIBLE_IPS);
          const hiddenCount = hostInterfaces.length - visibleInterfaces.length;

          return (
            <li key={host.id}>
              <button
                type="button"
                onClick={() => onEdit(host)}
                className="w-full text-left px-4 py-3.5 flex flex-col gap-2.5 hover:bg-foreground/[0.03] transition-colors"
              >
                {/* Top row: icon + hostname + type chip */}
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
                    variant="flat"
                    startContent={
                      isVirtual ? (
                        <Cpu size={10} className="ml-1" />
                      ) : (
                        <HardDrive size={10} className="ml-1" />
                      )
                    }
                    classNames={{
                      base: isVirtual
                        ? "h-6 bg-secondary/15 border border-secondary/30 shrink-0"
                        : "h-6 bg-foreground/[0.06] border border-foreground/[0.10] shrink-0",
                      content: isVirtual
                        ? "text-[10px] font-mono uppercase tracking-wider px-1.5 text-secondary font-medium"
                        : "text-[10px] font-mono uppercase tracking-wider px-1.5 text-default-400 font-medium",
                    }}
                  >
                    {isVirtual ? "VM" : "Phys"}
                  </Chip>
                </div>

                {/* Labels */}
                {hostLabels.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pl-12">
                    {hostLabels.map((l) => (
                      <Chip
                        key={l.id}
                        size="sm"
                        variant="flat"
                        startContent={<TagIcon size={10} className="ml-1" />}
                        classNames={{
                          base: "h-5 bg-primary/15 border border-primary/30",
                          content:
                            "text-[9px] uppercase tracking-wider px-1.5 text-primary-300 font-medium",
                        }}
                      >
                        {l.name}
                      </Chip>
                    ))}
                  </div>
                )}

                {/* IPs */}
                {hostInterfaces.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 pl-12">
                    {visibleInterfaces.map((iface) => (
                      <Chip
                        key={iface.id}
                        size="sm"
                        variant="flat"
                        startContent={
                          <Network size={10} className="ml-1" />
                        }
                        classNames={{
                          base: "h-5 bg-foreground/[0.04] border border-foreground/[0.08]",
                          content:
                            "text-[9px] font-mono tracking-wider px-1.5 text-default-500 font-medium",
                        }}
                      >
                        {iface.ip}
                      </Chip>
                    ))}
                    {hiddenCount > 0 && (
                      <Chip
                        size="sm"
                        variant="flat"
                        classNames={{
                          base: "h-5 bg-foreground/[0.04] border border-foreground/[0.08]",
                          content:
                            "text-[9px] font-mono tracking-wider px-2 text-default-400 font-medium",
                        }}
                      >
                        +{hiddenCount}
                      </Chip>
                    )}
                  </div>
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
        <Table
          aria-label="Hosts"
          removeWrapper
          onRowAction={(key) => {
            const host = hosts.find((h) => h.id === String(key));
            if (host) onEdit(host);
          }}
          classNames={{
            base: "min-w-full",
            table: "min-w-full",
            thead:
              "[&>tr]:first:!shadow-none [&>tr]:bg-foreground/[0.03] [&>tr]:!rounded-none",
            th: "h-11 bg-transparent text-[10px] uppercase tracking-[0.18em] font-medium text-default-400 border-b border-foreground/[0.06] first:pl-6 last:pr-6 px-4",
            td: "py-4 px-4 first:pl-6 last:pr-6 text-sm border-b border-foreground/[0.04]",
            tr: "cursor-pointer transition-colors hover:bg-foreground/[0.03] data-[hover=true]:bg-foreground/[0.03] data-[odd=true]:bg-transparent",
          }}
        >
          <TableHeader>
            <TableColumn key="hostname">Hostname</TableColumn>
            <TableColumn key="uuid">ID</TableColumn>
            <TableColumn key="type">Type</TableColumn>
            <TableColumn key="label">Labels</TableColumn>
            <TableColumn key="ips">IP addresses</TableColumn>
          </TableHeader>
          <TableBody items={hosts}>
            {(host) => {
              const isVirtual = !!host.virtual;
              const hostLabels = host.label_ids
                .map((id) => labelsById.get(id))
                .filter((l): l is Label => !!l)
                .sort((a, b) =>
                  a.name.localeCompare(b.name, undefined, {
                    sensitivity: "base",
                  })
                );

              const hostInterfaces = interfacesByHost.get(host.id) ?? [];
              const visibleInterfaces = hostInterfaces.slice(0, MAX_VISIBLE_IPS);
              const hiddenCount =
                hostInterfaces.length - visibleInterfaces.length;

              return (
                <TableRow key={host.id}>
                  <TableCell>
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
                  </TableCell>

                  <TableCell>
                    <UuidChip value={host.id} truncate={false} />
                  </TableCell>

                  <TableCell>
                    <Chip
                      size="sm"
                      variant="flat"
                      startContent={
                        isVirtual ? (
                          <Cpu size={10} className="ml-1" />
                        ) : (
                          <HardDrive size={10} className="ml-1" />
                        )
                      }
                      classNames={{
                        base: isVirtual
                          ? "h-6 bg-secondary/15 border border-secondary/30"
                          : "h-6 bg-foreground/[0.06] border border-foreground/[0.10]",
                        content: isVirtual
                          ? "text-[10px] font-mono uppercase tracking-wider px-1.5 text-secondary font-medium"
                          : "text-[10px] font-mono uppercase tracking-wider px-1.5 text-default-400 font-medium",
                      }}
                    >
                      {isVirtual ? "Virtual" : "Physical"}
                    </Chip>
                  </TableCell>

                  <TableCell>
                    {hostLabels.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {hostLabels.map((l) => (
                          <Chip
                            key={l.id}
                            size="sm"
                            variant="flat"
                            startContent={
                              <TagIcon size={10} className="ml-1" />
                            }
                            classNames={{
                              base: "h-6 bg-primary/15 border border-primary/30",
                              content:
                                "text-[10px] uppercase tracking-wider px-1.5 text-primary-300 font-medium",
                            }}
                          >
                            {l.name}
                          </Chip>
                        ))}
                      </div>
                    ) : (
                      <span className="text-default-400/60 italic text-xs">
                        —
                      </span>
                    )}
                  </TableCell>

                  <TableCell>
                    {hostInterfaces.length > 0 ? (
                      <Tooltip
                        delay={300}
                        radius="md"
                        classNames={{
                          content:
                            "bg-content1/95 border border-foreground/[0.08] px-3 py-2",
                        }}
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
                                  {iface.ip}
                                </span>
                              </div>
                            ))}
                          </div>
                        }
                      >
                        <div className="flex flex-wrap gap-1.5">
                          {visibleInterfaces.map((iface) => (
                            <Chip
                              key={iface.id}
                              size="sm"
                              variant="flat"
                              startContent={
                                <Network size={10} className="ml-1" />
                              }
                              classNames={{
                                base: "h-6 bg-foreground/[0.04] border border-foreground/[0.08]",
                                content:
                                  "text-[10px] font-mono tracking-wider px-1.5 text-default-500 font-medium",
                              }}
                            >
                              {iface.ip}
                            </Chip>
                          ))}
                          {hiddenCount > 0 && (
                            <Chip
                              size="sm"
                              variant="flat"
                              classNames={{
                                base: "h-6 bg-foreground/[0.04] border border-foreground/[0.08]",
                                content:
                                  "text-[10px] font-mono tracking-wider px-2 text-default-400 font-medium",
                              }}
                            >
                              +{hiddenCount}
                            </Chip>
                          )}
                        </div>
                      </Tooltip>
                    ) : (
                      <span className="text-default-400/60 italic text-xs">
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
  );
}
