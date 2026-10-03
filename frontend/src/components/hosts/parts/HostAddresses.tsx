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
  highlighted,
  extra,
}: {
  iface: HostOverviewInterface;
  highlighted: boolean;
  extra?: ReactNode;
}) {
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
    tag = `· ${iface.label}`;
  }
  return (
    <span
      className={
        "flex flex-1 items-baseline gap-2 min-w-0 rounded px-1 -mx-1 " +
        (highlighted ? "bg-primary/10 ring-1 ring-primary/30" : "")
      }
      title={lineTitle(iface)}
    >
      <span className="font-mono tabular-nums text-[13px] leading-5 min-w-[15ch] shrink-0">{addr}</span>
      {tag && <span className={`text-[11px] text-default-400 truncate ${mono ? "font-mono tabular-nums" : ""}`}>{tag}</span>}
      {extra}
    </span>
  );
}

/** `+N` after the one address a list row shows; the native title lists the
 *  rest (a HeroUI Tooltip per row would add an overlay and a tab stop). */
function More({ others }: { others: HostOverviewInterface[] }) {
  if (others.length === 0) return null;
  return (
    <span
      className="ml-auto shrink-0 rounded-full border border-foreground/[0.10] px-1.5 font-mono text-[10px] leading-4 text-default-400"
      title={others.map((i) => `${i.label}  ${i.ip ?? i.addressing}`).join("\n")}
    >
      +{others.length}
    </span>
  );
}

/**
 * The Addresses column (§3.3), in the backend's order (by IP, IP-less last).
 *
 * - `lines="one"` (compact list rows): ONE address — the search hit when
 *   there is one, else the first interface that has an address or a DHCP
 *   lease — and `+N` for the others, so every row has the same height.
 * - `lines="addressed"` (comfortable list rows, #189): every address on its
 *   own line.
 * - In both, interfaces with no address at all (bond members, bridge ports,
 *   `addressing: none`) are left out of the row while the host has any
 *   address; the inline panel and the detail list them.
 * - `compact`: the first two lines (plus the hit), the rest folded into `+N`.
 * - default: every interface on its own line.
 */
export function HostAddresses({
  row,
  highlightIfaceId,
  compact = false,
  lines = "all",
}: {
  row: HostOverview;
  highlightIfaceId?: string | null;
  compact?: boolean;
  lines?: "all" | "addressed" | "one";
}) {
  const ifaces = row.interfaces;
  if (ifaces.length === 0) {
    return <span className="text-xs italic text-default-400/70">no interfaces</span>;
  }

  const addressed = ifaces.filter((i) => i.addressing !== "none" || i.ip);
  const pool = addressed.length > 0 ? addressed : ifaces;
  if (lines === "addressed") {
    return (
      <span className="flex flex-col min-w-0">
        {pool.map((iface) => (
          <Line key={iface.id} iface={iface} highlighted={iface.id === highlightIfaceId} />
        ))}
      </span>
    );
  }
  if (lines === "one") {
    const primary = (highlightIfaceId && pool.find((i) => i.id === highlightIfaceId)) || pool[0];
    const others = addressed.filter((i) => i !== primary);
    return (
      <span className="flex min-w-0">
        <Line
          iface={primary}
          highlighted={primary.id === highlightIfaceId}
          extra={<More others={others} />}
        />
      </span>
    );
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
            .map((i) => `${i.label} ${i.ip ?? i.addressing}`)
            .join("\n")}
        >
          +{hidden}
        </span>
      )}
    </span>
  );
}
