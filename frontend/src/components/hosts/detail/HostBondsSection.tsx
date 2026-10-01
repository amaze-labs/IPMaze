import type { ReactNode } from "react";
import { Cable } from "lucide-react";

import type { HostOverview, HostOverviewBond, HostOverviewInterface } from "@/api/schemas";
import { DetailsSection } from "@/components/common/DetailsSection";
import { CabledToCell, useIfaceCtx, type IfaceCtx } from "@/components/hosts/parts/HostInterfaceCells";
import type { SiteNameOf } from "@/components/hosts/parts/HostInterfacesTable";
import { tableHead } from "@/components/common/Section";

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <>
      <dt className={`pt-1 ${tableHead}`}>{k}</dt>
      <dd className="flex flex-wrap items-center gap-x-2 gap-y-1.5 min-w-0 text-[13px]">{children}</dd>
    </>
  );
}

function Bond({ bond, row, ctx }: { bond: HostOverviewBond; row: HostOverview; ctx: IfaceCtx }) {
  const members = bond.member_ids
    .map((id) => ctx.byId.get(id))
    .filter((i): i is HostOverviewInterface => !!i);
  const device = bond.interface_id ? ctx.byId.get(bond.interface_id) : undefined;
  const bridgedBy = device ? row.interfaces.filter((i) => i.bridged_to_interface_id === device.id) : [];
  const n = device?.network;

  return (
    <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] sm:grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-2 px-5 sm:px-6 py-3.5">
      <Row k="Bond">
        <span className="font-mono font-medium text-foreground">{bond.name}</span>
        <span className="text-default-400">{bond.mode}</span>
      </Row>
      <Row k="Members">
        {members.length === 0 ? (
          <span className="text-default-400 italic">no members</span>
        ) : (
          // In bond order: the first is the primary of an active-backup bond.
          members.map((m, i) => (
            <span
              key={m.id}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg border border-foreground/[0.08]"
            >
              <span className="font-mono text-xs text-foreground">{m.name}</span>
              {i === 0 && bond.mode === "active-backup" && (
                <span className="text-[10px] uppercase tracking-wider font-semibold text-success">primary</span>
              )}
              {m.cabled_to && (
                <span className="text-default-400">
                  <CabledToCell iface={m} ctx={ctx} />
                </span>
              )}
            </span>
          ))
        )}
      </Row>
      <Row k="Carries">
        {device?.ip ? (
          <span className="font-mono tabular-nums text-foreground">{device.ip}</span>
        ) : device?.addressing === "dhcp" ? (
          <span className="font-mono text-secondary">dhcp</span>
        ) : (
          <span className="text-default-400">no address</span>
        )}
        {n && (
          <span className="text-xs text-default-400">
            <span className="font-mono tabular-nums">{n.subnet}</span>
            {n.description && ` · ${n.description}`}
            {n.vlan !== null && ` · VLAN ${n.vlan}`}
          </span>
        )}
        {bridgedBy.length > 0 && (
          <span className="text-xs text-default-400">
            · bridged by <span className="font-mono text-foreground">{bridgedBy.map((b) => b.name).join(", ")}</span>
          </span>
        )}
      </Row>
    </dl>
  );
}

/** §3.6 item 5. Omitted when the host has no bond. */
export function HostBondsSection({ row, siteName }: { row: HostOverview; siteName: SiteNameOf }) {
  const ctx = useIfaceCtx(row, siteName);
  if (row.bonds.length === 0) return null;
  return (
    <DetailsSection
      title="Bonds"
      icon={<Cable size={12} />}
      rightSlot={<span className="text-[10px] font-mono text-default-500">{row.bonds.length}</span>}
      padded={false}
    >
      <div className="divide-y divide-foreground/[0.05]">
        {row.bonds.map((b) => (
          <Bond key={b.id} bond={b} row={row} ctx={ctx} />
        ))}
      </div>
    </DetailsSection>
  );
}
