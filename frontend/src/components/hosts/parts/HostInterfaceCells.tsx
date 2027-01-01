/**
 * One interface of an overview row, cell by cell. Shared by the table layout
 * and the card layout of `HostInterfacesTable` so the two can never say
 * different things about the same interface.
 */
import { useMemo, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Wifi } from "lucide-react";

import { SubnetPlace } from "@/components/common/SubnetPlace";
import type { HostOverview, HostOverviewBond, HostOverviewInterface } from "@/api/schemas";
import { ApplianceKindIcon } from "@/components/appliances/parts";
import { Chip } from "@/components/common/Chip";
import { LinkSpeed } from "@/components/common/LinkSpeed";
import { PortTypeSpeed } from "@/components/common/PortType";
import { PoeChip } from "@/components/common/Poe";
import { CopyableValue } from "@/components/common/CopyableValue";
import { PublicOf } from "@/components/common/PublicAddressesField";
import { extraPublicAddresses } from "@/lib/publicAddresses";
import i18n from "@/i18n";
import { hasSocket, isUnconnected, endHidden } from "@/lib/hostConnections";
import { RESERVED_SPLIT, wifiConnection } from "@/lib/interfaces";
import { cabledPortName } from "@/lib/ports";
import { useVmBridges } from "@/lib/useVmBridges";
import { hides } from "@/lib/hidden";
import { HiddenEnd } from "@/components/common/HiddenEnd";
import { PathInline } from "@/components/inLine/parts";
import { useHostHref } from "./HostBits";

/** Site id → its name, for the network's site link. */
export type SiteNameOf = (siteId: string) => string | undefined;

/** Everything a cell resolves against the row it belongs to. */
export interface IfaceCtx {
  /** A VM has no ports of its own. */
  physical: boolean;
  vmBridges: ReadonlySet<string>;
  byId: Map<string, HostOverviewInterface>;
  bondsById: Map<string, HostOverviewBond>;
  /** Interface id → names of the interfaces on this host bridged onto it. */
  bridgedBy: Map<string, string[]>;
  siteName: SiteNameOf;
  hostHref: (hostId: string) => string;
}

export function useIfaceCtx(row: HostOverview, siteName: SiteNameOf): IfaceCtx {
  const hostHref = useHostHref();
  const vmBridges = useVmBridges();
  const maps = useMemo(() => {
    const byId = new Map(row.interfaces.map((i) => [i.id, i]));
    const bondsById = new Map(row.bonds.map((b) => [b.id, b]));
    const bridgedBy = new Map<string, string[]>();
    for (const i of row.interfaces) {
      if (!i.bridged_to_interface_id) continue;
      const list = bridgedBy.get(i.bridged_to_interface_id);
      if (list) list.push(i.label);
      else bridgedBy.set(i.bridged_to_interface_id, [i.label]);
    }
    return { byId, bondsById, bridgedBy };
  }, [row]);
  return { ...maps, physical: row.kind === "physical", siteName, hostHref, vmBridges };
}

const dash = <span className="text-default-400/60 text-xs">—</span>;

const linkCls =
  "hover:text-link transition-colors underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50 rounded-sm";
const sub = "text-[11px] text-default-400";

function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center h-4 px-1.5 rounded-full border border-foreground/[0.10] text-default-500 text-[9px] uppercase tracking-wider font-medium">
      {children}
    </span>
  );
}

/** Name + Bond (the bond's device row, in the LAG colour as on the
 *  appliance page) / Tagged chips. */
export function NameCell({ iface }: { iface: HostOverviewInterface }) {
  const { t } = useTranslation("hosts");
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {/* No name recorded (#201): what is known about it, muted. */}
      {iface.name ? (
        <span className="font-mono text-xs font-medium text-foreground">{iface.name}</span>
      ) : (
        <span className="font-mono text-xs italic text-default-400" title={t("ifaceCells.noName")}>
          {iface.label}
        </span>
      )}
      {iface.represents_bond_id && (
        <Chip mono tone="lag" className="h-4 px-1.5 text-[10px]">
          {t("ifaceCells.bond")}
        </Chip>
      )}
      {iface.tagged && <Tag>{t("ifaceCells.tagged")}</Tag>}
    </span>
  );
}

/** The interface's address, and its public one under it (#610). */
export function IpCell({ iface }: { iface: HostOverviewInterface }) {
  if (!extraPublicAddresses(iface.ip, iface.public_addresses).length) return <OwnIp iface={iface} />;
  if (!iface.ip && iface.addressing !== "dhcp") return <PublicOf ip={null} addresses={iface.public_addresses} copy alone />;
  return (
    <span className="flex min-w-0 flex-col">
      <OwnIp iface={iface} />
      <PublicOf ip={iface.ip} addresses={iface.public_addresses} copy className="text-xs" />
    </span>
  );
}

function OwnIp({ iface }: { iface: HostOverviewInterface }) {
  if (iface.ip) {
    return <CopyableValue value={iface.ip} kind="IP" className="font-mono tabular-nums text-xs text-foreground" />;
  }
  if (iface.addressing === "dhcp") return <span className="font-mono text-xs text-secondary">dhcp</span>;
  if (hides(iface, "ip")) return <HiddenEnd className="text-xs" />;
  return dash;
}

export function NetworkCell({ iface, ctx }: { iface: HostOverviewInterface; ctx: IfaceCtx }) {
  const n = iface.network;
  if (!n) return hides(iface, "network") ? <HiddenEnd className="text-xs" /> : dash;
  // A site-less network in the overview is a mesh VPN's range (#343).
  const site = n.site_id ? ctx.siteName(n.site_id) : undefined;
  const bits: ReactNode[] = [];
  if (n.description) bits.push(<span key="d">{n.description}</span>);
  if (n.vlan !== null) bits.push(<span key="v" className="font-mono tabular-nums whitespace-nowrap">VLAN {n.vlan}</span>);
  if (!n.site_id) bits.push(<span key="m">{i18n.t("networks:mesh")}</span>);
  else if (site) {
    bits.push(
      <Link key="s" to={`/sites/${n.site_id}`} className={linkCls}>
        {site}
      </Link>
    );
  }
  return (
    <span className="flex flex-col min-w-0">
      <Link to={`/networks/${n.id}`} className={`font-mono tabular-nums text-xs text-link ${linkCls}`}>
        {n.subnet}
        <SubnetPlace id={n.id} siteShown />
      </Link>
      {bits.length > 0 && (
        <span className={sub}>
          {bits.map((b, i) => (
            <span key={i}>
              {i > 0 && " · "}
              {b}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

export function MacCell({ iface }: { iface: HostOverviewInterface }) {
  if (!iface.mac) return dash;
  return <CopyableValue value={iface.mac} kind="MAC" className="font-mono tabular-nums text-xs text-default-500" />;
}

const ADDRESSING_DOT = {
  static: "w-1.5 h-1.5 bg-success",
  dhcp: "w-1.5 h-1.5 bg-secondary",
  // Larger, so its two halves read.
  reserved: `w-2 h-2 bg-content3 ${RESERVED_SPLIT}`,
  none: "w-1.5 h-1.5 bg-default-300",
} as const;

export function AddressingCell({ iface }: { iface: HostOverviewInterface }) {
  const { t } = useTranslation("hosts");
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-default-500">
      <span className={`rounded-full ${ADDRESSING_DOT[iface.addressing]}`} aria-hidden />
      {t(`ifaceCells.addressing.${iface.addressing}`)}
    </span>
  );
}

/** Bond members (on the bond's device row, in bond order — first = primary),
 *  the bond a member is in, the interface this one sits on, and what on this
 *  host sits on it. Said as "on eth0", never "bridge" (#649): the same link
 *  records a bridge (vmbr0) and a VLAN (eth0.20). */
function bondBridgeParts(iface: HostOverviewInterface, ctx: IfaceCtx): ReactNode[] {
  const parts: ReactNode[] = [];
  const mono = "font-mono text-xs text-foreground";
  if (iface.represents_bond_id) {
    const bond = ctx.bondsById.get(iface.represents_bond_id);
    const members = (bond?.member_ids ?? []).map((id) => ctx.byId.get(id)?.name).filter(Boolean);
    if (members.length) {
      parts.push(
        <span key="m" title={bond ? (bond.mode === "active-backup" ? i18n.t("hosts:ifaceCells.activeBackupTitle") : bond.mode) : undefined} className={mono}>
          {members.join(" + ")}
        </span>
      );
    }
  }
  if (iface.bond_id) {
    const bond = ctx.bondsById.get(iface.bond_id);
    parts.push(
      <Chip key="in" mono tone="lag" title={i18n.t("hosts:ifaceCells.memberOfBond")}>
        {bond?.name ?? i18n.t("hosts:ifaceCells.bond")}
      </Chip>
    );
  }
  if (iface.bridged_to_interface_id) {
    const target = ctx.byId.get(iface.bridged_to_interface_id);
    parts.push(
      <span key="on">
        <Trans
          ns="hosts"
          i18nKey="ifaceCells.bridgeOn"
          values={{ name: target?.name ?? i18n.t("hosts:ifaceCells.anotherInterface") }}
          components={{ sub: <span className={sub} />, mono: <span className={mono} /> }}
        />
      </span>
    );
  }
  const by = ctx.bridgedBy.get(iface.id);
  if (by?.length) {
    parts.push(
      <span key="by">
        <span className={sub} title={i18n.t("hosts:ifaceCells.bridgedBy")}>→ </span>
        <span className={mono}>{by.join(", ")}</span>
      </span>
    );
  }
  return parts;
}

/** Whether `bondBridgeParts` would say anything, without building it. Kept
 *  next to it: the two must agree on every case. */
export function hasBondBridge(iface: HostOverviewInterface, ctx: IfaceCtx): boolean {
  if (iface.represents_bond_id) {
    const bond = ctx.bondsById.get(iface.represents_bond_id);
    if ((bond?.member_ids ?? []).some((id) => ctx.byId.get(id)?.name)) return true;
  }
  return !!iface.bond_id || !!iface.bridged_to_interface_id || !!ctx.bridgedBy.get(iface.id)?.length;
}

export function BondBridgeCell({ iface, ctx }: { iface: HostOverviewInterface; ctx: IfaceCtx }) {
  const parts = bondBridgeParts(iface, ctx);
  return parts.length ? <span className="inline-flex flex-wrap items-baseline gap-x-2">{parts}</span> : dash;
}

/** `sw-core-01 · Port 1` (an AP's intrinsic port 0 reads "Uplink") linking
 *  to the appliance, or `nas-01 · eth1` linking to that host — in the
 *  front-panel colours (appliance orange, host green), as `PeerLink`. */
export function CabledToCell({ iface, ctx }: { iface: HostOverviewInterface; ctx: IfaceCtx }) {
  const end = <ConnectionEnd iface={iface} ctx={ctx} />;
  const far = !iface.poe_needed ? end : (
    <span className="inline-flex min-w-0 max-w-full items-center gap-2">
      {end}
      <PoeChip need={iface.poe_needed} state={iface.poe_in} />
    </span>
  );
  if (!iface.path.length) return far;
  return (
    <span className="inline-flex min-w-0 max-w-full flex-col gap-0.5">
      {far}
      <PathInline path={iface.path} />
    </span>
  );
}

/** Whether the interface has a socket of its own, so a port to show. */
export const hasPort = (iface: HostOverviewInterface, ctx: IfaceCtx) =>
  ctx.physical &&
  hasSocket(iface, { cabled: !!iface.cabled_to || endHidden(iface), air: !!iface.wifi, network: iface.network, vmBridges: ctx.vmBridges });

/** The interface's port (#726): its type and speed, "—" on one that has no
 *  socket of its own. */
export function PortCell({ iface, ctx }: { iface: HostOverviewInterface; ctx: IfaceCtx }) {
  if (!hasPort(iface, ctx)) return dash;
  return <PortTypeSpeed media={iface.media} speed={iface.speed} />;
}

/** The speed to expect from the interface's cable. `cell`: under a column that
 *  says so already. */
export function ExpectedSpeedCell({ iface, cell }: { iface: HostOverviewInterface; cell?: boolean }) {
  if (!iface.cabled_to) return cell ? dash : null;
  return <LinkSpeed cell={cell} speed={iface.link_speed} own={iface.speed} far={iface.cabled_to.speed} className={cell ? undefined : "text-[11px]"} />;
}

function ConnectionEnd({ iface, ctx }: { iface: HostOverviewInterface; ctx: IfaceCtx }) {
  const { t } = useTranslation("hosts");
  const c = iface.cabled_to;
  // On the air instead of a cable (#204): the Wi-Fi, and the AP it is pinned to.
  if (!c && iface.wifi) {
    return (
      <Link
        to={`/wifis/${iface.wifi.wifi_id}`}
        className="inline-flex min-w-0 max-w-full items-center gap-1.5 font-mono text-xs text-foreground hover:underline underline-offset-2"
      >
        <Wifi size={12} className="shrink-0 text-default-500" aria-label="Wi-Fi" />
        <span className="truncate">{wifiConnection(iface.wifi)}</span>
      </Link>
    );
  }
  if (!c) {
    if (hides(iface, "cabled_to")) return <HiddenEnd className="text-xs" />;
    return isUnconnected(iface, ctx.vmBridges) ? <span className="text-default-500">{t("hostForm.notConnected")}</span> : dash;
  }
  if (c.kind === "appliance") {
    const port = cabledPortName(c);
    const body = (
      <>
        {c.appliance_kind && <ApplianceKindIcon kind={c.appliance_kind} size={12} />}
        <span className="truncate">
          {c.appliance_name ?? t("detail.actions.fallbackAppliance")}
          {port && <> · {port}</>}
        </span>
      </>
    );
    const cls = "inline-flex min-w-0 max-w-full items-center gap-1.5 font-mono text-xs text-appliance-fg";
    return c.appliance_id ? (
      <Link to={`/appliances/${c.appliance_id}`} className={`${cls} hover:underline underline-offset-2`}>
        {body}
      </Link>
    ) : (
      <span className={cls}>{body}</span>
    );
  }
  const label = (
    <span className="truncate">
      {c.hostname ?? t("detail.actions.fallbackHost")}
      {c.interface && <> · {c.interface}</>}
    </span>
  );
  const cls = "inline-flex min-w-0 max-w-full font-mono text-xs text-success-fg";
  return c.host_id ? (
    <Link to={ctx.hostHref(c.host_id)} className={`${cls} hover:underline underline-offset-2`}>
      {label}
    </Link>
  ) : (
    <span className={cls}>{label}</span>
  );
}

/** A VM interface's bridges on its nodes: `pve-01 · vmbr0`, one per line. */
export function VmBridgesCell({ iface, ctx }: { iface: HostOverviewInterface; ctx: IfaceCtx }) {
  const more = hides(iface, "bridges");
  if (iface.bridges.length === 0 && !more) return dash;
  return (
    <span className="flex flex-col">
      {iface.bridges.map((b) => (
        <Link key={b.bridge_interface_id} to={ctx.hostHref(b.host_id)} className={`font-mono text-xs text-foreground ${linkCls}`}>
          {b.hostname}
          <span className="text-default-400"> · {b.interface}</span>
        </Link>
      ))}
      {more && <HiddenEnd className="text-xs" />}
    </span>
  );
}
