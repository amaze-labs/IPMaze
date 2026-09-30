import type { ReactNode } from "react";

import type { HostOverview, HostOverviewInterface } from "@/api/schemas";
import {
  AddressingCell,
  BondBridgeCell,
  CabledToCell,
  IpCell,
  MacCell,
  NameCell,
  NetworkCell,
  VmBridgesCell,
  bondBridgeParts,
  useIfaceCtx,
  type IfaceCtx,
  type SiteNameOf,
} from "./HostInterfaceCells";

export type { SiteNameOf } from "./HostInterfaceCells";

export interface HostInterfacesTableProps {
  row: HostOverview;
  /** Site id → name, for each network's site link. */
  siteName: SiteNameOf;
  /** Per-interface actions (the detail page's Connect / Disconnect / Detach);
   *  omitted = read-only, no actions column. */
  actions?: (iface: HostOverviewInterface) => ReactNode;
}

/** The relational columns worth a column for this row: always the one that
 *  matches the host's kind (cabling for a physical host, VM bridges for a
 *  virtual one), the others only when some interface has something to say. */
function columnsFor(row: HostOverview, ctx: IfaceCtx) {
  const ifs = row.interfaces;
  return {
    bond: ifs.some((i) => bondBridgeParts(i, ctx).length > 0),
    cabled: row.kind === "physical" || ifs.some((i) => i.cabled_to !== null),
    bridges: row.kind === "virtual" || ifs.some((i) => i.bridges.length > 0),
  };
}

const th =
  "text-left px-2.5 py-2 text-[10px] uppercase tracking-[0.14em] font-medium text-default-400 whitespace-nowrap bg-content2 border-b border-foreground/[0.06]";
const td = "px-2.5 py-1.5 align-middle whitespace-nowrap border-b border-foreground/[0.04] group-last:border-b-0";

/**
 * A host's interfaces (§3.5 / §3.6 item 3). Container-query driven: a table
 * from `@2xl` of the SURROUNDING pane (an inline panel under a tree row is
 * narrower than the viewport), one card per interface below it.
 */
export function HostInterfacesTable({ row, siteName, actions }: HostInterfacesTableProps) {
  const ctx = useIfaceCtx(row, siteName);

  if (row.interfaces.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-foreground/[0.10] px-4 py-5 text-center text-xs text-default-400">
        No interfaces recorded for this host.
      </div>
    );
  }

  const cols = columnsFor(row, ctx);

  return (
    <div className="@container">
      <div className="hidden @2xl:block overflow-x-auto rounded-2xl border border-foreground/[0.06] bg-content1">
        <table className="w-full border-separate border-spacing-0 text-xs">
          <thead>
            <tr>
              <th className={th}>Name</th>
              <th className={th}>IP</th>
              <th className={th}>Network</th>
              <th className={th}>MAC</th>
              <th className={th}>Addressing</th>
              {cols.bond && <th className={th}>Bond / bridge</th>}
              {cols.cabled && <th className={th}>Cabled to</th>}
              {cols.bridges && <th className={th}>VM bridges</th>}
              {actions && (
                <th className={th}>
                  <span className="sr-only">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {row.interfaces.map((iface) => (
              <tr key={iface.id} className="group">
                <td className={td}><NameCell iface={iface} /></td>
                <td className={td}><IpCell iface={iface} /></td>
                <td className={td}><NetworkCell iface={iface} ctx={ctx} /></td>
                <td className={td}><MacCell iface={iface} /></td>
                <td className={td}><AddressingCell iface={iface} /></td>
                {cols.bond && <td className={td}><BondBridgeCell iface={iface} ctx={ctx} /></td>}
                {cols.cabled && <td className={td}><CabledToCell iface={iface} ctx={ctx} /></td>}
                {cols.bridges && <td className={td}><VmBridgesCell iface={iface} ctx={ctx} /></td>}
                {actions && <td className={`${td} text-right`}>{actions(iface)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="@2xl:hidden flex flex-col gap-2">
        {row.interfaces.map((iface) => (
          <InterfaceCard key={iface.id} iface={iface} ctx={ctx} cols={cols} actions={actions} />
        ))}
      </ul>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-[10px] uppercase tracking-[0.14em] text-default-400 pt-0.5">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}

/** Narrow-pane layout: the same cells as the table, stacked. Empty
 *  relational fields are skipped rather than printed as a dash. */
function InterfaceCard({
  iface,
  ctx,
  cols,
  actions,
}: {
  iface: HostOverviewInterface;
  ctx: IfaceCtx;
  cols: ReturnType<typeof columnsFor>;
  actions?: (iface: HostOverviewInterface) => ReactNode;
}) {
  const hasBond = bondBridgeParts(iface, ctx).length > 0;
  return (
    <li className="rounded-xl border border-foreground/[0.06] bg-content1 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <NameCell iface={iface} />
        <AddressingCell iface={iface} />
      </div>
      <dl className="mt-2 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5">
        <Field label="IP"><IpCell iface={iface} /></Field>
        <Field label="Network"><NetworkCell iface={iface} ctx={ctx} /></Field>
        <Field label="MAC"><MacCell iface={iface} /></Field>
        {cols.bond && hasBond && <Field label="Bond / bridge"><BondBridgeCell iface={iface} ctx={ctx} /></Field>}
        {iface.cabled_to && <Field label="Cabled to"><CabledToCell iface={iface} ctx={ctx} /></Field>}
        {iface.bridges.length > 0 && <Field label="VM bridges"><VmBridgesCell iface={iface} ctx={ctx} /></Field>}
      </dl>
      {actions && <div className="mt-2 flex flex-wrap justify-end gap-1.5">{actions(iface)}</div>}
    </li>
  );
}
