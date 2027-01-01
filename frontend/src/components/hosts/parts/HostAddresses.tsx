import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { SubnetPlace } from "@/components/common/SubnetPlace";
import type { HostOverview, HostOverviewInterface } from "@/api/schemas";
import { HiddenEnd } from "@/components/common/HiddenEnd";
import { PublicOf } from "@/components/common/PublicAddressesField";
import { hides } from "@/lib/hidden";
import { extraPublicAddresses, publicAddressesText } from "@/lib/publicAddresses";

/** Lines kept in `compact` mode before the rest fold into `+N`. */
const COMPACT_LINES = 2;

/** The network an address line names, the same on every line (#212): its
 *  `VLAN N` (or its subnet when it has none), mono. Its description is in
 *  the line's title only (#328): beside it, it truncated to "VLAN 10 · Ser…"
 *  even at 1440 px. */
function NetTag({ network }: { network: NonNullable<HostOverviewInterface["network"]> }) {
  return (
    <span className="min-w-0 truncate font-mono tabular-nums text-[11px] text-default-400">
      {network.vlan !== null ? `VLAN ${network.vlan}` : network.subnet}
      {network.vlan === null && <SubnetPlace id={network.id} siteShown />}
    </span>
  );
}

function lineTitle(iface: HostOverviewInterface): string {
  const n = iface.network;
  // Unnamed and on a network (#201): the label IS the network, said below.
  const parts = iface.name || !n ? [iface.label] : [];
  if (n) {
    parts.push(n.subnet);
    if (n.description) parts.push(n.description);
    if (n.vlan !== null) parts.push(`VLAN ${n.vlan}`);
  }
  return parts.join(" · ");
}

function Line({
  iface,
  extra,
  withPublic = false,
}: {
  iface: HostOverviewInterface;
  extra?: ReactNode;
  withPublic?: boolean;
}) {
  const { t } = useTranslation("common");
  // No address of its own and no lease (#610): the public one is its address.
  const onlyPublic = iface.ip || iface.addressing === "dhcp" ? null : publicAddressesText(iface.public_addresses);
  let addr: ReactNode;
  if (iface.addressing === "dhcp") {
    // The address is real but the DHCP server owns it (#134).
    addr = <span className="text-secondary">dhcp</span>;
  } else if (iface.ip) {
    addr = <span className="text-foreground">{iface.ip}</span>;
  } else if (onlyPublic) {
    addr = (
      <>
        <span className="text-foreground">{onlyPublic}</span>{" "}
        <span className="font-sans text-[11px] text-default-400">{t("publicWord")}</span>
      </>
    );
  } else if (hides(iface, "ip")) {
    addr = <HiddenEnd className="font-sans text-xs" />;
  } else {
    addr = <span className="text-default-400/60">—</span>;
  }
  const line = (
    <span
      className="flex flex-1 items-baseline gap-2 min-w-0 rounded px-1 -mx-1"
      title={lineTitle(iface)}
    >
      <span className="font-mono tabular-nums text-[13px] leading-5 min-w-[15ch] shrink-0">{addr}</span>
      {iface.network ? (
        <NetTag network={iface.network} />
      ) : (
        // No network to name: the interface — italic when the label stands
        // in for a name nobody recorded (#201).
        <span className={`min-w-0 truncate font-mono text-[11px] text-default-400 ${iface.name ? "" : "italic"}`}>{iface.label}</span>
      )}
      {extra}
    </span>
  );
  if (!withPublic || !hasPublicLine(iface)) return line;
  // Under its own IP (#610): beside it, both it and the network were cut off.
  return (
    <span className="flex flex-col min-w-0">
      {line}
      <PublicOf alone ip={iface.ip} addresses={iface.public_addresses} className="text-[13px] leading-5" />
    </span>
  );
}

/** A comfortable row gives the public address a second line when the first
 *  isn't already showing it; `HostMacs` leaves the same room. */
const hasPublicLine = (i: HostOverviewInterface) =>
  (i.ip !== null || i.addressing === "dhcp") && extraPublicAddresses(i.ip, i.public_addresses).length > 0;

/** An interface in a native title: its address, else its public one, else why none. */
const addressText = (i: HostOverviewInterface) =>
  i.ip ?? (i.addressing === "dhcp" ? null : publicAddressesText(i.public_addresses)) ?? i.addressing;

/** `+N` after the one address a list row shows; the native title lists the
 *  rest (a HeroUI Tooltip per row would add an overlay and a tab stop). */
function More({ others }: { others: HostOverviewInterface[] }) {
  if (others.length === 0) return null;
  return (
    <span
      className="ml-auto shrink-0 rounded-full border border-foreground/[0.10] px-1.5 font-mono text-[10px] leading-4 text-default-400"
      title={others.map((i) => `${i.label}  ${addressText(i)}`).join("\n")}
    >
      +{others.length}
    </span>
  );
}

/**
 * The interfaces a list row draws one line each for, in the backend's order:
 * every addressed one (`addressed`), or the first of them with the others
 * folded into `+N` (`one`). Address-less interfaces only while the host has
 * no address at all. ONE rule, so a column beside Addresses (the flat
 * table's MAC) lines up with it line for line.
 */
export function addressLines(
  row: HostOverview,
  lines: "addressed" | "one",
  lead: string | null = null,
): { shown: HostOverviewInterface[]; others: HostOverviewInterface[] } {
  // `lead` (#524): the network a list is about — the Split's network pick —
  // whose interfaces come first, so a host on two networks leads with the
  // address it is listed for. Otherwise the backend's order.
  const ifaces = lead
    ? [...row.interfaces.filter((i) => i.network?.id === lead), ...row.interfaces.filter((i) => i.network?.id !== lead)]
    : row.interfaces;
  const addressed = ifaces.filter((i) => i.addressing !== "none" || i.ip || i.public_addresses.length);
  const pool = addressed.length > 0 ? addressed : ifaces;
  if (lines === "addressed") return { shown: pool, others: [] };
  const primary = pool.slice(0, 1);
  return { shown: primary, others: addressed.filter((i) => i !== primary[0]) };
}

/** How many 20px lines a comfortable row takes: what a long list guesses a
 *  row's height from before drawing it (`useRowWindow`, #615). */
export const addressLineCount = (row: HostOverview) =>
  addressLines(row, "addressed").shown.reduce((n, i) => n + (hasPublicLine(i) ? 2 : 1), 0);

/** The MAC of each line `HostAddresses` draws, at the same line height, so
 *  each sits beside its address; `—` where none is recorded. */
export function HostMacs({ row, lines, lead = null }: { row: HostOverview; lines: "addressed" | "one"; lead?: string | null }) {
  if (row.interfaces.length === 0) return null;
  return (
    <span className="flex flex-col min-w-0">
      {addressLines(row, lines, lead).shown.map((iface) => (
        <Fragment key={iface.id}>
          {iface.mac ? (
            <span className="font-mono tabular-nums text-[11px] leading-5 text-default-500" title={iface.label}>
              {iface.mac}
            </span>
          ) : (
            <span className="text-xs leading-5 text-default-400/60">—</span>
          )}
          {lines === "addressed" && hasPublicLine(iface) && <span className="h-5" aria-hidden />}
        </Fragment>
      ))}
    </span>
  );
}

/**
 * The Addresses column (§3.3), in the backend's order (by IP, IP-less last).
 *
 * - `lines="one"` (compact list rows): ONE address — the first interface
 *   that has an address or a DHCP lease — and `+N` for the others, so every row has the same height.
 * - `lines="addressed"` (comfortable list rows, #189): every address on its
 *   own line.
 * - In both, interfaces with no address at all (bond members, bridge ports,
 *   `addressing: none`) are left out of the row while the host has any
 *   address; the inline panel and the detail list them.
 * - `compact`: the first two lines, the rest folded into `+N`.
 * - default: every interface on its own line.
 */
export function HostAddresses({
  row,
  compact = false,
  lines = "all",
  lead = null,
}: {
  row: HostOverview;
  compact?: boolean;
  lines?: "all" | "addressed" | "one";
  /** The network whose address leads (`addressLines`), in the row modes. */
  lead?: string | null;
}) {
  const { t } = useTranslation("hosts");
  const ifaces = row.interfaces;
  if (ifaces.length === 0) {
    return <span className="text-xs italic text-default-400/70">{t("bits.noInterfaces")}</span>;
  }

  if (lines === "addressed") {
    return (
      <span className="flex flex-col min-w-0">
        {addressLines(row, lines, lead).shown.map((iface) => (
          <Line key={iface.id} iface={iface} withPublic />
        ))}
      </span>
    );
  }
  if (lines === "one") {
    const { shown: [primary], others } = addressLines(row, lines, lead);
    return (
      <span className="flex min-w-0">
        <Line iface={primary} extra={<More others={others} />} />
      </span>
    );
  }

  let shown = ifaces;
  if (compact && ifaces.length > COMPACT_LINES) {
    shown = ifaces.slice(0, COMPACT_LINES);
  }
  const hidden = ifaces.length - shown.length;

  return (
    <span className="flex flex-col min-w-0">
      {shown.map((iface) => (
        <Line key={iface.id} iface={iface} />
      ))}
      {hidden > 0 && (
        <span
          className="text-[11px] text-default-400 font-mono leading-5"
          title={ifaces
            .filter((i) => !shown.includes(i))
            .map((i) => `${i.label} ${addressText(i)}`)
            .join("\n")}
        >
          +{hidden}
        </span>
      )}
    </span>
  );
}
