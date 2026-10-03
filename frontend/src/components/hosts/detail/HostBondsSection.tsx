import type { HostOverview, HostOverviewBond, HostOverviewInterface } from "@/api/schemas";
import { Chip } from "@/components/common/Chip";
import { Section } from "@/components/common/Section";
import { CabledToCell, useIfaceCtx, type IfaceCtx } from "@/components/hosts/parts/HostInterfaceCells";
import type { SiteNameOf } from "@/components/hosts/parts/HostInterfacesTable";

/** One bond as a hairline row, like the appliance page's connection rows:
 *  its name and mode, its members in bond order with where each is cabled
 *  (the first is the primary of an active-backup bond), then the address
 *  its device row carries. */
function BondRow({ bond, row, ctx }: { bond: HostOverviewBond; row: HostOverview; ctx: IfaceCtx }) {
  const members = bond.member_ids
    .map((id) => ctx.byId.get(id))
    .filter((i): i is HostOverviewInterface => !!i);
  const device = bond.interface_id ? ctx.byId.get(bond.interface_id) : undefined;
  const bridgedBy = device ? row.interfaces.filter((i) => i.bridged_to_interface_id === device.id) : [];

  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-t border-foreground/[0.06] py-2 text-[13px] first:border-t-0 first:pt-0">
      <span className="font-mono font-medium text-foreground">{bond.name}</span>
      <Chip mono tone="lag">
        {bond.mode}
      </Chip>
      <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        {members.length === 0 ? (
          <span className="text-default-400">no members</span>
        ) : (
          members.map((m, i) => (
            <span key={m.id} className="inline-flex min-w-0 items-center gap-1.5">
              <span className="font-mono text-xs text-default-500">{m.label}</span>
              {i === 0 && bond.mode === "active-backup" && (
                <Chip uppercase className="text-foreground">
                  primary
                </Chip>
              )}
              {m.cabled_to && <CabledToCell iface={m} ctx={ctx} />}
            </span>
          ))
        )}
      </span>
      <span className="ml-auto shrink-0 font-mono text-xs text-default-400">
        {device?.ip ? (
          <span className="tabular-nums text-foreground">{device.ip}</span>
        ) : device?.addressing === "dhcp" ? (
          <span className="text-secondary">dhcp</span>
        ) : (
          "no address"
        )}
        {device?.network && <span className="tabular-nums"> · {device.network.subnet}</span>}
        {bridgedBy.length > 0 && <> · bridged by {bridgedBy.map((b) => b.label).join(", ")}</>}
      </span>
    </div>
  );
}

/** §3.6 item 5. Omitted when the host has no bond. */
export function HostBondsSection({ row, siteName }: { row: HostOverview; siteName: SiteNameOf }) {
  const ctx = useIfaceCtx(row, siteName);
  if (row.bonds.length === 0) return null;
  return (
    <Section title="Bonds" right={row.bonds.length}>
      {row.bonds.map((b) => (
        <BondRow key={b.id} bond={b} row={row} ctx={ctx} />
      ))}
    </Section>
  );
}
