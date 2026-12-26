import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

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
  hasBondBridge,
  useIfaceCtx,
  type IfaceCtx,
  type SiteNameOf,
} from "./HostInterfaceCells";
import { tableHead } from "@/components/common/Section";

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
    bond: ifs.some((i) => hasBondBridge(i, ctx)),
    cabled: row.kind === "physical" || ifs.some((i) => i.cabled_to !== null || i.wifi !== null),
    // a Wi-Fi is a connection, not a cable (#204)
    wireless: ifs.some((i) => i.wifi !== null),
    bridges: row.kind === "virtual" || ifs.some((i) => i.bridges.length > 0),
  };
}

const th = `text-left px-2.5 pb-2 whitespace-nowrap ${tableHead}`;
const td = "px-2.5 py-2 align-middle whitespace-nowrap border-t border-foreground/[0.06]";

// Short of room, the MAC goes under the name and the addressing under the IP:
// two columns less, and no text cut.
const wide = "hidden @5xl:table-cell";
const under = "mt-0.5 @5xl:hidden";

/**
 * A host's interfaces (§3.5 / §3.6 item 3), as hairline rows straight in the
 * surrounding section — no frame of their own. Container-query driven: a
 * table from `@2xl` of the SURROUNDING pane (an inline panel under a tree row
 * is narrower than the viewport), one compact row per interface below it.
 * Between `@2xl` and `@5xl` the table folds two columns under others.
 */
export function HostInterfacesTable({ row, siteName, actions }: HostInterfacesTableProps) {
  const { t } = useTranslation(["hosts", "common"]);
  const ctx = useIfaceCtx(row, siteName);

  if (row.interfaces.length === 0) {
    return <p className="text-[13px] text-default-400">{t("ifaceTable.empty")}</p>;
  }

  const cols = columnsFor(row, ctx);

  return (
    <div className="@container">
      <div className="hidden @2xl:block overflow-x-auto -mx-2.5">
        <table className="w-full border-separate border-spacing-0 text-xs">
          <thead>
            <tr>
              <th className={th}>{t("common:fields.name")}</th>
              <th className={th}>IP</th>
              <th className={th}>{t("common:fields.network")}</th>
              <th className={`${th} ${wide}`}>MAC</th>
              <th className={`${th} ${wide}`}>{t("ifaceTable.addressing")}</th>
              {cols.bond && <th className={th}>{t("ifaceTable.bondBridge")}</th>}
              {cols.cabled && <th className={th}>{cols.wireless ? t("ifaceTable.connectedTo") : t("ifaceTable.cabledTo")}</th>}
              {cols.bridges && <th className={th}>{t("ifaceTable.vmBridges")}</th>}
              {actions && (
                <th className={th}>
                  <span className="sr-only">{t("ifaceTable.actions")}</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {row.interfaces.map((iface) => (
              <tr key={iface.id}>
                <td className={td}>
                  <NameCell iface={iface} />
                  {iface.mac && <div className={under}><MacCell iface={iface} /></div>}
                </td>
                <td className={td}>
                  {/* Folded, neither "none" nor DHCP is said twice; a static one
                      with no IP keeps its dash: that one is missing. */}
                  <div className={iface.addressing === "none" && !iface.public_addresses.length ? "hidden @5xl:block" : undefined}>
                    <IpCell iface={iface} />
                  </div>
                  {iface.addressing !== "dhcp" && <div className={under}><AddressingCell iface={iface} /></div>}
                </td>
                <td className={td}><NetworkCell iface={iface} ctx={ctx} /></td>
                <td className={`${td} ${wide}`}><MacCell iface={iface} /></td>
                <td className={`${td} ${wide}`}><AddressingCell iface={iface} /></td>
                {cols.bond && <td className={td}><BondBridgeCell iface={iface} ctx={ctx} /></td>}
                {cols.cabled && <td className={td}><CabledToCell iface={iface} ctx={ctx} /></td>}
                {cols.bridges && <td className={td}><VmBridgesCell iface={iface} ctx={ctx} /></td>}
                {actions && <td className={`${td} text-right`}>{actions(iface)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="@2xl:hidden">
        {row.interfaces.map((iface) => (
          <InterfaceRow key={iface.id} iface={iface} ctx={ctx} actions={actions} />
        ))}
      </ul>
    </div>
  );
}

/** Narrow-pane layout, one hairline row per interface: the name and its
 *  address, then where it lands (network, bond / bridge, cable, VM bridges,
 *  MAC). Only what the interface has is printed — never a dash. */
function InterfaceRow({
  iface,
  ctx,
  actions,
}: {
  iface: HostOverviewInterface;
  ctx: IfaceCtx;
  actions?: (iface: HostOverviewInterface) => ReactNode;
}) {
  const hasAddress = !!iface.ip || iface.addressing === "dhcp" || iface.public_addresses.length > 0;
  const lands: ReactNode[] = [];
  if (iface.network) lands.push(<NetworkCell key="n" iface={iface} ctx={ctx} />);
  if (hasBondBridge(iface, ctx)) lands.push(<BondBridgeCell key="b" iface={iface} ctx={ctx} />);
  if (iface.cabled_to || iface.wifi) lands.push(<CabledToCell key="c" iface={iface} ctx={ctx} />);
  if (iface.bridges.length > 0) lands.push(<VmBridgesCell key="v" iface={iface} ctx={ctx} />);
  if (iface.mac) lands.push(<MacCell key="m" iface={iface} />);
  const act = actions?.(iface);

  return (
    <li className="flex flex-col gap-1 border-t border-foreground/[0.06] py-2 first:border-t-0 first:pt-0">
      {/* Wraps: a longer language's action labels move to their own line
          instead of pushing past the card (#333). */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        <NameCell iface={iface} />
        {hasAddress && <IpCell iface={iface} />}
        {act && <span className="ml-auto flex shrink-0 flex-wrap justify-end gap-1">{act}</span>}
      </div>
      {lands.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1">{lands}</div>
      )}
    </li>
  );
}
