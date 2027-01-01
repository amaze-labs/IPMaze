import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { HostOverview, HostOverviewInterface } from "@/api/schemas";
import {
  AddressingCell,
  BondBridgeCell,
  CabledToCell,
  ExpectedSpeedCell,
  IpCell,
  MacCell,
  NameCell,
  NetworkCell,
  PortCell,
  VmBridgesCell,
  hasBondBridge,
  hasPort,
  useIfaceCtx,
  type IfaceCtx,
  type SiteNameOf,
} from "./HostInterfaceCells";
import { tableHead } from "@/components/common/Section";
import { hides } from "@/lib/hidden";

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
    cabled: row.kind === "physical" || ifs.some((i) => i.cabled_to !== null || i.wifi !== null || hides(i, "cabled_to")),
    // Only a box has sockets (#726).
    port: row.kind === "physical",
    bridges: row.kind === "virtual" || ifs.some((i) => i.bridges.length > 0 || hides(i, "bridges")),
  };
}

// A long heading wraps before it pushes the last column out.
const th = `text-left align-bottom px-2.5 pb-2 ${tableHead}`;
const td = "px-2.5 py-2 align-middle whitespace-nowrap border-t border-foreground/[0.06]";

// Short of room, the MAC goes under the name, the addressing under the IP and
// the expected speed under the far end: three columns less, and no text cut.
// A box, whose port takes two columns more (#726), folds the first two sooner
// and stays on the compact rows for longer.
const wide = "hidden @5xl:table-cell";
const under = "mt-0.5 @5xl:hidden";
const FOLD = { wide, under, block: "hidden @5xl:block", table: "@2xl:block", rows: "@2xl:hidden" };
const BOX_FOLD = {
  wide: "hidden @[82rem]:table-cell",
  under: "mt-0.5 @[82rem]:hidden",
  block: "hidden @[82rem]:block",
  table: "@4xl:block",
  rows: "@4xl:hidden",
};

/**
 * A host's interfaces (§3.5 / §3.6 item 3), as hairline rows straight in the
 * surrounding section — no frame of their own. Container-query driven: a
 * table from `@2xl` (a box: `@4xl`) of the SURROUNDING pane (an inline panel
 * under a tree row is narrower than the viewport), one compact row per
 * interface below it.
 * In between, the table folds columns under others (`FOLD`).
 */
export function HostInterfacesTable({ row, siteName, actions }: HostInterfacesTableProps) {
  const { t } = useTranslation(["hosts", "common"]);
  const ctx = useIfaceCtx(row, siteName);

  if (row.interfaces.length === 0) {
    return <p className="text-[13px] text-default-400">{t("ifaceTable.empty")}</p>;
  }

  const cols = columnsFor(row, ctx);
  const fold = cols.port ? BOX_FOLD : FOLD;

  return (
    <div className="@container">
      <div className={`relative hidden ${fold.table} overflow-x-auto -mx-2.5`}>
        <table className="w-full border-separate border-spacing-0 text-xs">
          <thead>
            <tr>
              <th className={th}>{t("common:fields.name")}</th>
              <th className={th}>IP</th>
              <th className={th}>{t("common:fields.network")}</th>
              <th className={`${th} ${fold.wide}`}>MAC</th>
              <th className={`${th} ${fold.wide}`}>{t("ifaceTable.addressing")}</th>
              {cols.bond && <th className={th}>{t("ifaceTable.bondBridge")}</th>}
              {cols.port && <th className={th}>{t("common:fields.port")}</th>}
              {cols.cabled && <th className={th}>{t("ifaceTable.connectedTo")}</th>}
              {cols.port && <th className={`${th} ${wide}`}>{t("ifaceTable.expectedSpeed")}</th>}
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
                  {iface.mac && <div className={fold.under}><MacCell iface={iface} /></div>}
                </td>
                <td className={td}>
                  {/* Folded, neither "none" nor DHCP is said twice; a static one
                      with no IP keeps its dash: that one is missing. */}
                  <div className={iface.addressing === "none" && !iface.public_addresses.length ? fold.block : undefined}>
                    <IpCell iface={iface} />
                  </div>
                  {iface.addressing !== "dhcp" && <div className={fold.under}><AddressingCell iface={iface} /></div>}
                </td>
                <td className={td}>
                  {/* The one text here with no bound: it wraps when the row is short of room. */}
                  <div className="min-w-36 whitespace-normal"><NetworkCell iface={iface} ctx={ctx} /></div>
                </td>
                <td className={`${td} ${fold.wide}`}><MacCell iface={iface} /></td>
                <td className={`${td} ${fold.wide}`}><AddressingCell iface={iface} /></td>
                {cols.bond && <td className={td}><BondBridgeCell iface={iface} ctx={ctx} /></td>}
                {cols.port && <td className={td}><PortCell iface={iface} ctx={ctx} /></td>}
                {cols.cabled && (
                  <td className={td}>
                    <CabledToCell iface={iface} ctx={ctx} />
                    {cols.port && <div className={under}><ExpectedSpeedCell iface={iface} /></div>}
                  </td>
                )}
                {cols.port && <td className={`${td} ${wide}`}><ExpectedSpeedCell iface={iface} cell /></td>}
                {cols.bridges && <td className={td}><VmBridgesCell iface={iface} ctx={ctx} /></td>}
                {actions && <td className={`${td} text-right`}>{actions(iface)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className={fold.rows}>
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
  const hasAddress = !!iface.ip || hides(iface, "ip") || iface.addressing === "dhcp" || iface.public_addresses.length > 0;
  const lands: ReactNode[] = [];
  if (iface.network) lands.push(<NetworkCell key="n" iface={iface} ctx={ctx} />);
  if (hasBondBridge(iface, ctx)) lands.push(<BondBridgeCell key="b" iface={iface} ctx={ctx} />);
  if (hasPort(iface, ctx)) lands.push(<PortCell key="p" iface={iface} ctx={ctx} />);
  if (iface.cabled_to || iface.wifi || hides(iface, "cabled_to")) lands.push(<CabledToCell key="c" iface={iface} ctx={ctx} />);
  if (iface.link_speed) lands.push(<ExpectedSpeedCell key="s" iface={iface} />);
  if (iface.bridges.length > 0 || hides(iface, "bridges")) lands.push(<VmBridgesCell key="v" iface={iface} ctx={ctx} />);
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
