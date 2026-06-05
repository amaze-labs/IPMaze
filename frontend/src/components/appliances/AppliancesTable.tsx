import { useMemo } from "react";
import {
  Button,
  Chip,
  Table,
  TableBody,
  TableCell,
  TableColumn,
  TableHeader,
  TableRow,
} from "@heroui/react";
import { Network as NetworkIcon, Pencil, Router, Wifi as WifiIcon } from "lucide-react";

import { ApplianceKind, NetworkAppliance, Site } from "@/api/schemas";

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

  return (
    <>
      {/* Mobile: card list */}
      <ul className="md:hidden flex flex-col gap-2">
        {appliances.map((a) => {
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
                    variant="flat"
                    startContent={<KindIcon size={10} className="ml-1" />}
                    classNames={{ base: kp.base, content: kp.content }}
                  >
                    {kp.label}
                  </Chip>
                </div>
              </button>
            </li>
          );
        })}
      </ul>

      {/* Desktop: full table */}
      <div className="hidden md:block">
        <Table
          aria-label="Appliances"
          removeWrapper
          onRowAction={(key) => {
            const a = appliances.find((x) => x.id === String(key));
            if (a) onEdit(a);
          }}
          classNames={{
            base: "min-w-full",
            table: "min-w-full",
            thead:
              "[&>tr]:first:!shadow-none [&>tr]:bg-foreground/[0.03] [&>tr]:!rounded-none",
            th: "h-11 bg-transparent text-[10px] uppercase tracking-[0.18em] font-medium text-default-400 border-b border-foreground/[0.06] first:pl-6 last:pr-6 px-4",
            td: "py-4 px-4 first:pl-6 last:pr-6 text-sm border-b border-foreground/[0.04]",
            tr: "cursor-pointer transition-colors hover:bg-foreground/[0.03] data-[hover=true]:bg-foreground/[0.03]",
          }}
        >
          <TableHeader>
            <TableColumn key="name">Name</TableColumn>
            <TableColumn key="kind">Type</TableColumn>
            <TableColumn key="site">Site</TableColumn>
            <TableColumn key="ports">Ports</TableColumn>
            <TableColumn key="mgmt">Management IP</TableColumn>
            <TableColumn key="actions" align="end">
              <span className="sr-only">Actions</span>
            </TableColumn>
          </TableHeader>
          <TableBody items={appliances}>
            {(a) => {
              const kp = KIND_PRESENTATION[a.kind];
              const KindIcon = kp.icon;
              return (
                <TableRow key={a.id}>
                  <TableCell>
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
                  </TableCell>

                  <TableCell>
                    <Chip
                      size="sm"
                      variant="flat"
                      startContent={<KindIcon size={10} className="ml-1" />}
                      classNames={{ base: kp.base, content: kp.content }}
                    >
                      {kp.label}
                    </Chip>
                  </TableCell>

                  <TableCell>
                    <span className="text-sm">{siteName(a)}</span>
                  </TableCell>

                  <TableCell>
                    <span className="font-mono tabular-nums text-default-500">
                      {a.ports.length}
                    </span>
                  </TableCell>

                  <TableCell>
                    {a.management_ip ? (
                      <span className="font-mono text-foreground/90">
                        {a.management_ip}
                      </span>
                    ) : (
                      <span className="text-default-400/50 italic font-sans text-xs">
                        N/A
                      </span>
                    )}
                  </TableCell>

                  <TableCell>
                    <div className="flex justify-end">
                      <Button
                        isIconOnly
                        size="sm"
                        radius="full"
                        variant="light"
                        className="h-8 w-8 min-w-8 text-default-400 hover:text-foreground"
                        onPress={() => onEdit(a)}
                        aria-label={`Edit ${a.name}`}
                      >
                        <Pencil size={14} />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            }}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
