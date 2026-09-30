import type { ReactNode } from "react";

import type { HostOverview, HostOverviewInterface } from "@/api/schemas";

/** Lines kept in `compact` mode before the rest fold into `+N`. */
const COMPACT_LINES = 2;

/** What an address line says after the address: `VLAN 20`, or the subnet
 *  when the network has no VLAN. */
const netTag = (iface: HostOverviewInterface) =>
  iface.network ? (iface.network.vlan !== null ? `VLAN ${iface.network.vlan}` : iface.network.subnet) : null;

function lineTitle(iface: HostOverviewInterface): string {
  const n = iface.network;
  const parts = [iface.name];
  if (n) {
    parts.push(n.subnet);
    if (n.description) parts.push(n.description);
    if (n.vlan !== null) parts.push(`VLAN ${n.vlan}`);
  }
  return parts.join(" · ");
}

function Line({ iface, highlighted }: { iface: HostOverviewInterface; highlighted: boolean }) {
  let addr: ReactNode;
  let tag: string | null;
  // `VLAN 20` / a subnet is a number to scan down a column: mono. The
  // `· name` forms are words.
  let mono = false;
  if (iface.addressing === "dhcp") {
    // The address is real but the DHCP server owns it (#134): say so, and
    // name the network by what a human calls it.
    addr = <span className="text-secondary">dhcp</span>;
    tag = iface.network ? `· ${iface.network.description || iface.network.subnet}` : null;
  } else if (iface.ip) {
    addr = <span className="text-foreground">{iface.ip}</span>;
    tag = netTag(iface);
    mono = true;
  } else {
    addr = <span className="text-default-400/60">—</span>;
    tag = `· ${iface.name}`;
  }
  return (
    <span
      className={
        "flex items-baseline gap-2 min-w-0 rounded px-1 -mx-1 " +
        (highlighted ? "bg-primary/10 ring-1 ring-primary/30" : "")
      }
      title={lineTitle(iface)}
    >
      <span className="font-mono tabular-nums text-[13px] leading-5 min-w-[15ch] shrink-0">{addr}</span>
      {tag && <span className={`text-[11px] text-default-400 truncate ${mono ? "font-mono tabular-nums" : ""}`}>{tag}</span>}
    </span>
  );
}

/**
 * The Addresses column (§3.3): every interface on its own line, in the
 * backend's order (by IP, IP-less last). `compact` keeps the first two — plus
 * the highlighted one when a search pointed past them — and folds the rest
 * into `+N`.
 */
export function HostAddresses({
  row,
  highlightIfaceId,
  compact = false,
}: {
  row: HostOverview;
  highlightIfaceId?: string | null;
  compact?: boolean;
}) {
  const ifaces = row.interfaces;
  if (ifaces.length === 0) {
    return <span className="text-xs italic text-default-400/70">no interfaces</span>;
  }

  let shown = ifaces;
  if (compact && ifaces.length > COMPACT_LINES) {
    shown = ifaces.slice(0, COMPACT_LINES);
    const hit = highlightIfaceId ? ifaces.find((i) => i.id === highlightIfaceId) : undefined;
    if (hit && !shown.includes(hit)) shown = [...shown, hit];
  }
  const hidden = ifaces.length - shown.length;

  return (
    <span className="flex flex-col min-w-0">
      {shown.map((iface) => (
        <Line key={iface.id} iface={iface} highlighted={iface.id === highlightIfaceId} />
      ))}
      {hidden > 0 && (
        <span
          className="text-[11px] text-default-400 font-mono leading-5"
          title={ifaces
            .filter((i) => !shown.includes(i))
            .map((i) => `${i.name} ${i.ip ?? i.addressing}`)
            .join("\n")}
        >
          +{hidden}
        </span>
      )}
    </span>
  );
}
