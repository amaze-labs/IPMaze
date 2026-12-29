import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { SubnetPlace } from "@/components/common/SubnetPlace";
import type { HostOverview, HostOverviewInterface, HostOverviewNetwork } from "@/api/schemas";
import { Section } from "@/components/common/Section";
import { useHostHref } from "@/components/hosts/parts/HostBits";
import type { SiteNameOf } from "@/components/hosts/parts/HostInterfacesTable";
import { ipToInt } from "@/lib/subnet";
import i18n, { locale } from "@/i18n";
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
        (a, b) => key(a) - key(b) || a.host.hostname.localeCompare(b.host.hostname, locale(), { numeric: true })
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
  const { t } = useTranslation("hosts");
  const href = useHostHref();
  const groups = useMemo(() => neighboursOf(row, rows), [row, rows]);
  if (groups.length === 0) return null;

  return (
    <Section title={t("detail.neighbours.title")} right={groups.length}>
      <div>
        {groups.map(({ net, hosts }) => {
          // A site-less network in the overview is a mesh VPN's range (#343).
          const site = net.site_id ? siteName(net.site_id) : i18n.t("networks:mesh");
          const meta = [net.description, net.vlan !== null ? `VLAN ${net.vlan}` : null, site].filter(Boolean);
          return (
            <div key={net.id} className="border-t border-foreground/[0.06] py-2.5 first:border-t-0 first:pt-0">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 mb-2">
                <Link
                  to={`/networks/${net.id}`}
                  className="font-mono tabular-nums text-[13px] font-medium text-link hover:underline underline-offset-2"
                >
                  {net.subnet}
                  <SubnetPlace id={net.id} siteShown />
                </Link>
                {meta.length > 0 && <span className="text-xs text-default-400">{meta.join(" · ")}</span>}
                <span className="ml-auto text-[11px] text-default-400">
                  {t("detail.neighbours.count", { count: hosts.length })}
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
                    className="inline-flex items-center h-7 px-2.5 rounded-full border border-foreground/[0.08] text-xs text-default-400 hover:text-foreground hover:border-foreground/20 transition-colors"
                  >
                    {t("detail.neighbours.more", { n: hosts.length - CAP })}
                  </Link>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </Section>
  );
}
