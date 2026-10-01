import { useMemo } from "react";
import { Link } from "react-router-dom";
import { Network as NetworkIcon } from "lucide-react";

import type { HostOverview, HostOverviewInterface, HostOverviewNetwork } from "@/api/schemas";
import { DetailsSection } from "@/components/common/DetailsSection";
import { useHostHref } from "@/components/hosts/parts/HostBits";
import type { SiteNameOf } from "@/components/hosts/parts/HostInterfacesTable";
import { ipToInt } from "@/lib/subnet";
import { plural } from "@/lib/utils";
import { HostChip } from "./HostPlacementSection";

/** Chips shown per network before the rest fold into "+N more". */
const CAP = 12;

interface Neighbour {
  host: HostOverview;
  iface: HostOverviewInterface;
}

/** Other hosts with an interface on each of this host's networks: one entry
 *  per host (its first interface there, the rows being IP-sorted), by IP,
 *  IP-less last, then hostname. */
function neighboursOf(row: HostOverview, rows: HostOverview[]) {
  const nets = new Map<string, HostOverviewNetwork>();
  for (const i of row.interfaces) if (i.network) nets.set(i.network.id, i.network);

  const byNet = new Map<string, Neighbour[]>();
  for (const other of rows) {
    if (other.id === row.id) continue;
    const seen = new Set<string>();
    for (const iface of other.interfaces) {
      const netId = iface.network?.id;
      if (!netId || !nets.has(netId) || seen.has(netId)) continue;
      seen.add(netId);
      const list = byNet.get(netId) ?? [];
      list.push({ host: other, iface });
      byNet.set(netId, list);
    }
  }

  // IP-less, and anything `ipToInt` can't read (NaN would make the
  // comparator inconsistent and the order arbitrary), sort last.
  const key = (n: Neighbour) => {
    const v = n.iface.ip ? ipToInt(n.iface.ip) : Number.NaN;
    return Number.isNaN(v) ? Number.MAX_SAFE_INTEGER : v;
  };
  return [...nets.values()]
    .map((net) => ({
      net,
      hosts: (byNet.get(net.id) ?? []).sort(
        (a, b) => key(a) - key(b) || a.host.hostname.localeCompare(b.host.hostname, undefined, { numeric: true })
      ),
    }))
    .filter((g) => g.hosts.length > 0);
}

/** §3.6 item 6: neighbours grouped by network. Omitted when there are none. */
export function HostNeighboursSection({
  row,
  rows,
  siteName,
}: {
  row: HostOverview;
  rows: HostOverview[];
  siteName: SiteNameOf;
}) {
  const href = useHostHref();
  const groups = useMemo(() => neighboursOf(row, rows), [row, rows]);
  if (groups.length === 0) return null;

  return (
    <DetailsSection
      title="On the same networks"
      icon={<NetworkIcon size={12} />}
      rightSlot={<span className="text-[10px] font-mono text-default-500">{groups.length}</span>}
      padded={false}
    >
      <div className="divide-y divide-foreground/[0.05]">
        {groups.map(({ net, hosts }) => {
          const site = siteName(net.site_id);
          const meta = [net.description, net.vlan !== null ? `VLAN ${net.vlan}` : null, site].filter(Boolean);
          return (
            <div key={net.id} className="px-5 sm:px-6 py-3">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 mb-2">
                <Link
                  to={`/networks/${net.id}`}
                  className="font-mono tabular-nums text-[13px] font-medium text-primary-300 hover:underline underline-offset-2"
                >
                  {net.subnet}
                </Link>
                {meta.length > 0 && <span className="text-xs text-default-400">{meta.join(" · ")}</span>}
                <span className="ml-auto text-[11px] text-default-400">
                  {plural(hosts.length, "neighbour")}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {hosts.slice(0, CAP).map(({ host, iface }) => (
                  <HostChip
                    key={host.id}
                    host={host}
                    href={href(host.id)}
                    note={
                      iface.ip ? (
                        <span className="font-mono tabular-nums text-[11px] text-default-400">{iface.ip}</span>
                      ) : iface.addressing === "dhcp" ? (
                        <span className="font-mono text-[11px] text-secondary">dhcp</span>
                      ) : undefined
                    }
                  />
                ))}
                {hosts.length > CAP && (
                  <Link
                    to={`/networks/${net.id}`}
                    className="inline-flex items-center h-7 px-2.5 rounded-full border border-foreground/[0.08] text-xs text-default-400 hover:text-foreground hover:border-primary/40 transition-colors"
                  >
                    +{hosts.length - CAP} more on the network page
                  </Link>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </DetailsSection>
  );
}
