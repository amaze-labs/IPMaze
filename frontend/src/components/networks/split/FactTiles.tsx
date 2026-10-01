import type { ReactNode } from "react";

import type { Network, NetworkAddress, NetworkUsage } from "@/api/schemas";
import { plural } from "@/lib/utils";

export interface FactTilesProps {
  network: Network;
  /** The address row with `gateway === true`, if the gateway is set. */
  gatewayRow?: NetworkAddress;
  usage?: NetworkUsage;
}

const firstThreeOctets = (ip: string) => {
  const parts = ip.split(".");
  return parts.length === 4 ? parts.slice(0, 3).join(".") : null;
};

/** `a` then `b`, with `b` shortened to its last octet when both share the
 *  first three: `10.10.10.53 · .54`. Anything else stays whole. */
function shorten(first: string, other: string): string {
  const p = firstThreeOctets(first);
  return p !== null && firstThreeOctets(other) === p ? "." + other.split(".")[3] : other;
}

function Tile({ label, value, sub, title }: { label: string; value: ReactNode; sub?: ReactNode; title?: string }) {
  return (
    <div className="rounded-2xl border border-foreground/[0.06] bg-content1/60 p-4 min-w-0">
      <div className="text-[10px] uppercase tracking-[0.18em] text-default-400">{label}</div>
      {/* Wraps instead of clipping: a DHCP range or three resolvers are
          longer than a narrow tile, and a cut-off address is a wrong one. */}
      <div className="mt-1.5 font-mono tabular-nums text-sm font-medium break-words" title={title}>
        {value}
      </div>
      {sub != null && (
        <div className="mt-0.5 text-xs text-default-400 flex items-center gap-1.5 min-w-0 whitespace-nowrap overflow-hidden">
          {sub}
        </div>
      )}
    </div>
  );
}

export default function FactTiles({ network, gatewayRow, usage }: FactTilesProps) {
  const dns = network.dhcp_dns ?? [];
  const dnsValue = dns.length ? dns.map((d, i) => (i === 0 ? d : shorten(dns[0], d))).join(" · ") : "—";
  const hasPool = !!(network.dhcp_start && network.dhcp_end);

  return (
    // Four across only when the PANE is wide enough (container query): at
    // 1280px the list pane and the sidebar leave each tile ~110px.
    <div className="@container">
      <div className="grid grid-cols-2 @3xl:grid-cols-4 gap-3">
        <Tile
          label="Gateway"
          value={network.gateway ?? "none"}
          sub={
            network.gateway ? (
              <>
                <span className="truncate" title={gatewayRow?.hostname ?? undefined}>
                  {gatewayRow?.hostname ?? "no owner recorded"}
                </span>
                {gatewayRow?.kind === "vip" && (
                  <span className="shrink-0 rounded-md border border-foreground/[0.08] bg-content2 px-1.5 text-[11px] leading-[17px] text-default-400">
                    CARP
                  </span>
                )}
              </>
            ) : (
              "not set"
            )
          }
        />
        {/* Tagged/untagged is not stored: the VLAN tile shows the number only,
            and a network without one says "none" (it may well be tagged). */}
        <Tile label="VLAN" value={network.vlan ?? "none"} />
        <Tile
          label="DHCP"
          value={hasPool ? `${network.dhcp_start} – ${shorten(network.dhcp_start!, network.dhcp_end!)}` : "none"}
          title={hasPool ? `${network.dhcp_start} – ${network.dhcp_end}` : undefined}
          sub={
            hasPool ? (
              <span className="truncate">
                {usage && (
                  <>
                    <span className="font-mono tabular-nums">{usage.dhcp_pool.toLocaleString()}</span> in pool ·{" "}
                    <span className="font-mono tabular-nums">{usage.dhcp_clients.toLocaleString()}</span> leased
                  </>
                )}
              </span>
            ) : (
              "all static"
            )
          }
        />
        <Tile
          label="DNS"
          value={dnsValue}
          title={dns.length ? dns.join(", ") : undefined}
          sub={dns.length ? plural(dns.length, "resolver") : "not set"}
        />
      </div>
    </div>
  );
}
