import { useMemo, useState } from "react";
import { Chip, Table, type SortDescriptor } from "@heroui/react";
import { Network as NetworkIcon, Pencil, Router, Wifi as WifiIcon } from "lucide-react";

import { ApplianceKind, NetworkAppliance, Site } from "@/api/schemas";
import { Button } from "@/components/ui/Button";
import { ipToInt } from "@/lib/subnet";

const KIND_PRESENTATION: Record<
  ApplianceKind,
  { label: string; icon: typeof Router; base: string; content: string }
> = {
  router: {
    label: "Router",
    icon: Router,
    base: "h-6 bg-primary/15 border border-primary/30",
    content:
      "text-[10px] font-mono uppercase tracking-wider px-1.5 text-primary font-medium",
  },
  switch: {
    label: "Switch",
    icon: NetworkIcon,
    base: "h-6 bg-secondary/15 border border-secondary/30",
    content:
      "text-[10px] font-mono uppercase tracking-wider px-1.5 text-secondary font-medium",
  },
  ap: {
    label: "AP",
    icon: WifiIcon,
    base: "h-6 bg-warning/15 border border-warning/30",
    content:
      "text-[10px] font-mono uppercase tracking-wider px-1.5 text-warning font-medium",
  },
};

// HeroUI 2's `removeWrapper` look: no card, a tinted header strip and
// hairline row rules. Cells stay transparent so the row's hover tint shows.
const thClass =
  "h-11 bg-transparent rounded-none after:hidden text-[10px] uppercase tracking-[0.18em] font-medium text-default-400 border-b border-foreground/[0.06] first:pl-6 last:pr-6 px-4";
const tdClass =
  "bg-transparent rounded-none py-4 px-4 first:pl-6 last:pr-6 text-sm border-b border-foreground/[0.04]";

interface AppliancesTableProps {
  appliances: NetworkAppliance[];
  sites: Site[];
  onEdit: (appliance: NetworkAppliance) => void;
}

export function AppliancesTable({
  appliances,
  sites,
  onEdit,
}: AppliancesTableProps) {
  const sitesById = useMemo(
    () => new Map(sites.map((s) => [s.id, s])),
    [sites],
  );

  const siteName = (a: NetworkAppliance) =>
    sitesById.get(a.site_id)?.name ?? "—";

  const [sortDescriptor, setSortDescriptor] = useState<SortDescriptor>({
    column: "name",
    direction: "ascending",
  });

  const sorted = useMemo(() => {
    const { column, direction } = sortDescriptor;
    const mul = direction === "descending" ? -1 : 1;
    const byName = (a: NetworkAppliance, b: NetworkAppliance) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    return [...appliances].sort((a, b) => {
      if (column === "mgmt") {
        // Numeric IP order; blank management IPs always sort last,
        // regardless of direction.
        const ai = a.management_ip ? ipToInt(a.management_ip) : NaN;
        const bi = b.management_ip ? ipToInt(b.management_ip) : NaN;
        const aNull = Number.isNaN(ai);
        const bNull = Number.isNaN(bi);
        if (aNull && bNull) return byName(a, b);
        if (aNull) return 1;
        if (bNull) return -1;
        return ai !== bi ? mul * (ai - bi) : byName(a, b);
      }
      if (column === "kind") {
        const r = a.kind.localeCompare(b.kind);
        return r !== 0 ? mul * r : byName(a, b);
      }
      // Default: name.
      return mul * byName(a, b);
    });
  }, [appliances, sortDescriptor]);

  return (
    <>
      {/* Mobile: card list */}
      <ul className="md:hidden flex flex-col gap-2">
        {sorted.map((a) => {
          const kp = KIND_PRESENTATION[a.kind];
          const KindIcon = kp.icon;
          return (
            <li key={a.id}>
              <button
                type="button"
                onClick={() => onEdit(a)}
                className="w-full text-left rounded-2xl bg-content1/40 border border-foreground/[0.06] p-4 hover:bg-foreground/[0.03] transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="relative shrink-0">
                    <div className="absolute inset-0 rounded-lg bg-gradient-primary blur-md opacity-40" />
                    <div className="relative w-8 h-8 rounded-lg bg-gradient-primary-vivid flex items-center justify-center text-white shadow-md shadow-primary/30">
                      <KindIcon size={14} strokeWidth={1.75} />
                    </div>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-mono font-medium truncate">{a.name}</p>
                    <p className="text-[11px] text-default-500 truncate">
                      {siteName(a)} · {a.ports.length} ports
                      {a.management_ip ? ` · ${a.management_ip}` : ""}
                    </p>
                  </div>
                  <Chip
                    size="sm"
                    variant="soft"
                    className={`rounded-full ${kp.base}`}
                  >
                    <KindIcon size={10} className="ml-1" />
                    <Chip.Label className={kp.content}>{kp.label}</Chip.Label>
                  </Chip>
                </div>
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
              aria-label="Appliances"
              className="min-w-full"
              sortDescriptor={sortDescriptor}
              onSortChange={setSortDescriptor}
              onRowAction={(key) => {
                const a = appliances.find((x) => x.id === String(key));
                if (a) onEdit(a);
              }}
            >
              <Table.Header className="[&>tr]:bg-foreground/[0.03]">
                <Table.Column id="name" isRowHeader allowsSorting className={thClass}>
                  {({ sortDirection }) => (
                    <Table.SortableColumnHeader sortDirection={sortDirection} className="justify-start gap-1">
                      Name
                    </Table.SortableColumnHeader>
                  )}
                </Table.Column>
                <Table.Column id="kind" allowsSorting className={thClass}>
                  {({ sortDirection }) => (
                    <Table.SortableColumnHeader sortDirection={sortDirection} className="justify-start gap-1">
                      Type
                    </Table.SortableColumnHeader>
                  )}
                </Table.Column>
                <Table.Column id="site" className={thClass}>
                  Site
                </Table.Column>
                <Table.Column id="ports" className={thClass}>
                  Ports
                </Table.Column>
                <Table.Column id="mgmt" allowsSorting className={thClass}>
                  {({ sortDirection }) => (
                    <Table.SortableColumnHeader sortDirection={sortDirection} className="justify-start gap-1">
                      Management IP
                    </Table.SortableColumnHeader>
                  )}
                </Table.Column>
                <Table.Column id="actions" className={`${thClass} text-end`}>
                  <span className="sr-only">Actions</span>
                </Table.Column>
              </Table.Header>
              <Table.Body>
                {sorted.map((a) => {
                  const kp = KIND_PRESENTATION[a.kind];
                  const KindIcon = kp.icon;
                  return (
                    <Table.Row
                      key={a.id}
                      id={a.id}
                      className="cursor-pointer transition-colors hover:bg-foreground/[0.03] data-[hovered=true]:bg-foreground/[0.03]"
                    >
                      <Table.Cell className={tdClass}>
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="relative shrink-0">
                            <div className="absolute inset-0 rounded-lg bg-gradient-primary blur-md opacity-40" />
                            <div className="relative w-8 h-8 rounded-lg bg-gradient-primary-vivid flex items-center justify-center text-white shadow-md shadow-primary/30 ring-inner-soft">
                              <KindIcon size={14} strokeWidth={1.75} />
                            </div>
                          </div>
                          <span className="font-mono font-medium text-foreground truncate">
                            {a.name}
                          </span>
                        </div>
                      </Table.Cell>

                      <Table.Cell className={tdClass}>
                        <Chip
                          size="sm"
                          variant="soft"
                          className={`rounded-full ${kp.base}`}
                        >
                          <KindIcon size={10} className="ml-1" />
                          <Chip.Label className={kp.content}>{kp.label}</Chip.Label>
                        </Chip>
                      </Table.Cell>

                      <Table.Cell className={tdClass}>
                        <span className="text-sm">{siteName(a)}</span>
                      </Table.Cell>

                      <Table.Cell className={tdClass}>
                        <span className="font-mono tabular-nums text-default-500">
                          {a.ports.length}
                        </span>
                      </Table.Cell>

                      <Table.Cell className={tdClass}>
                        {a.management_ip ? (
                          <span className="font-mono text-foreground/90">
                            {a.management_ip}
                          </span>
                        ) : (
                          <span className="text-default-400/50 italic font-sans text-xs">
                            N/A
                          </span>
                        )}
                      </Table.Cell>

                      <Table.Cell className={tdClass}>
                        <div className="flex justify-end">
                          <Button
                            isIconOnly
                            size="sm"
                            variant="ghost"
                            className="rounded-full h-8 w-8 min-w-8 text-default-400 hover:text-foreground"
                            onPress={() => onEdit(a)}
                            aria-label={`Edit ${a.name}`}
                          >
                            <Pencil size={14} />
                          </Button>
                        </div>
                      </Table.Cell>
                    </Table.Row>
                  );
                })}
              </Table.Body>
            </Table.Content>
          </Table.ScrollContainer>
        </Table>
      </div>
    </>
  );
}
