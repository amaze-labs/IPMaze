import type { RefObject } from "react";
import { Link } from "react-router-dom";
import { MapPin, Network as NetworkIcon, Plus, Search, Waypoints } from "lucide-react";

import type { Cluster, Network, Site, Vip } from "@/api/schemas";
import { ClusterChip } from "@/components/common/ClusterChip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { TextInput } from "@/components/ui/fields";
import { ipToInt } from "@/lib/subnet";
import { cn, plural } from "@/lib/utils";

export interface VipListPaneProps {
  vips: Vip[];
  networks: Map<string, Network>;
  sites: Map<string, Site>;
  clusters: Map<string, Cluster>;
  selectedId: string | null;
  search: string;
  onSearch: (q: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  canWrite: boolean;
  onCreate: () => void;
}

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** The VIPs by site, then network, each network's VIPs in address order. */
export function VipListPane(p: VipListPaneProps) {
  const bySite = new Map<string, Map<string, Vip[]>>();
  for (const v of p.vips) {
    const net = p.networks.get(v.network_id);
    if (!net) continue;
    const byNet = bySite.get(net.site_id) ?? new Map<string, Vip[]>();
    bySite.set(net.site_id, byNet);
    byNet.set(net.id, [...(byNet.get(net.id) ?? []), v]);
  }
  const siteName = (id: string) => p.sites.get(id)?.name ?? "—";
  const groups = [...bySite].sort((a, b) => natural(siteName(a[0]), siteName(b[0])));

  return (
    <section
      aria-label="VIP list"
      className="flex h-full min-h-0 w-full flex-col bg-content1 md:w-[360px] md:shrink-0 md:border-r md:border-foreground/[0.06]"
    >
      <div className="flex flex-col gap-2.5 border-b border-foreground/[0.06] px-4 pb-3 pt-4">
        <div className="flex items-center gap-2">
          <h1 className="text-base font-semibold">VIPs</h1>
          <span className="text-xs text-default-400">
            {p.vips.length} in {plural(groups.length, "site")}
          </span>
          <ReadOnlyTooltip show={!p.canWrite}>
            <Button size="sm" variant="outline" className="ml-auto" startContent={<Plus size={13} />} isDisabled={!p.canWrite} onPress={p.onCreate}>
              Add VIP
            </Button>
          </ReadOnlyTooltip>
        </div>
        <TextInput
          ref={p.searchRef}
          aria-label="Search VIPs"
          placeholder="Name, IP, cluster or network"
          value={p.search}
          onValueChange={p.onSearch}
          isClearable
          size="sm"
          startContent={<Search size={14} />}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {groups.length === 0 ? (
          <p className="flex items-center gap-2 px-4 py-6 text-sm text-default-400">
            <Waypoints size={14} aria-hidden /> {p.search ? "No VIP matches." : "No VIPs yet."}
          </p>
        ) : (
          groups.map(([siteId, byNet]) => {
            const count = [...byNet.values()].reduce((n, vs) => n + vs.length, 0);
            return (
              <div key={siteId}>
                <div className="flex items-center gap-2 px-4 pb-1 pt-3.5 text-[12.5px] font-semibold text-default-500">
                  <MapPin size={13} aria-hidden />
                  {siteName(siteId)}
                  <span className="ml-auto text-xs font-normal text-default-400">{plural(count, "VIP")}</span>
                </div>
                {[...byNet]
                  .sort((a, b) => ipToInt(p.networks.get(a[0])!.subnet.split("/")[0]) - ipToInt(p.networks.get(b[0])!.subnet.split("/")[0]))
                  .map(([netId, vs]) => {
                    const net = p.networks.get(netId)!;
                    return (
                      <div key={netId}>
                        <div className="flex items-center gap-1.5 px-4 pb-1 pt-1.5 pl-[30px] font-mono text-xs text-default-400">
                          <NetworkIcon size={12} aria-hidden />
                          {net.subnet}
                          {net.vlan != null && <span>· VLAN {net.vlan}</span>}
                        </div>
                        {[...vs]
                          .sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip))
                          .map((v) => {
                            const cluster = v.cluster_id ? p.clusters.get(v.cluster_id) : undefined;
                            return (
                              <Link
                                key={v.id}
                                to={`/vips/${v.id}`}
                                aria-current={v.id === p.selectedId ? "page" : undefined}
                                className={cn(
                                  "block border-l-2 py-2 pl-[30px] pr-4 transition-colors focus-visible:outline-none focus-visible:bg-foreground/[0.04]",
                                  v.id === p.selectedId ? "border-primary bg-primary/[0.09]" : "border-transparent hover:bg-foreground/[0.02]"
                                )}
                              >
                                <span className="flex items-center gap-2">
                                  <span className="font-mono text-[13.5px] font-medium text-vip">{v.ip}</span>
                                  {cluster && (
                                    <span className="ml-auto">
                                      <ClusterChip cluster={cluster} />
                                    </span>
                                  )}
                                </span>
                                <span className="mt-0.5 block truncate text-xs text-default-400">
                                  <span className="font-mono text-default-500">{v.hostname}</span>
                                  {v.description ? ` · ${v.description}` : ""}
                                </span>
                              </Link>
                            );
                          })}
                      </div>
                    );
                  })}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
