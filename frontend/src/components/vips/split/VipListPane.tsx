import type { RefObject } from "react";
import { Link } from "react-router-dom";
import { Layers, MapPin, Network as NetworkIcon, Plus, Search, Waypoints } from "lucide-react";

import type { Cluster, Network, Site, Vip } from "@/api/schemas";
import { ClusterChip } from "@/components/common/ClusterChip";
import { EmptyState, NoMatches } from "@/components/common/EmptyState";
import { SplitListHead, listCount, splitListPane } from "@/components/common/SplitList";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";
import { ipToInt } from "@/lib/subnet";
import { cn, plural } from "@/lib/utils";

export interface VipListPaneProps {
  /** The VIPs to list: the site scope and the search applied. */
  vips: Vip[];
  /** How many VIPs the site scope alone leaves (before the search). */
  scopedCount: number;
  /** Every VIP, before the scope and the search. */
  total: number;
  networks: Map<string, Network>;
  sites: Map<string, Site>;
  clusters: Map<string, Cluster>;
  selectedId: string | null;
  /** The `?site=` scope, shown and changed by the picker. */
  siteId: string | null;
  onSiteChange: (siteId: string | null) => void;
  /** A VIP's route, with the scope kept. */
  vipHref: (id: string) => string;
  search: string;
  onSearch: (q: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  canWrite: boolean;
  onCreate: () => void;
}

const ALL_SITES = "__all__";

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
  const sortedSites = [...p.sites.values()].sort((a, b) => natural(a.name, b.name));
  const scopeName = p.siteId ? p.sites.get(p.siteId)?.name : undefined;

  return (
    <section aria-label="VIP list" className={splitListPane}>
      <div className="flex flex-col gap-2.5 border-b border-foreground/[0.06] px-4 pb-3 pt-4">
        <SplitListHead
          title="VIPs"
          count={listCount(p.vips.length, p.total, !!p.siteId || p.search.trim() !== "")}
          action={
            <ReadOnlyTooltip show={!p.canWrite}>
              <Button size="sm" variant="outline" startContent={<Plus size={13} />} isDisabled={!p.canWrite} aria-label="Add VIP" onPress={p.onCreate}>
                <span className="max-sm:hidden">Add VIP</span>
              </Button>
            </ReadOnlyTooltip>
          }
        />
        <TextInput
          ref={p.searchRef}
          aria-label="Search VIPs"
          placeholder="Name, IP, cluster or network"
          value={p.search}
          onValueChange={p.onSearch}
          isClearable
          startContent={<Search size={16} />}
          endContent={
            p.search ? undefined : (
              <kbd className="hidden rounded-small border border-foreground/[0.1] px-1.5 font-mono text-[11px] text-default-400 md:inline">/</kbd>
            )
          }
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
        {/* The ?site= scope, visible and clearable. "All sites" is an item
            too, so clearing works from the list on a phone. */}
        <SelectInput
          aria-label="Filter by site"
          size="sm"
          placeholder="All sites"
          value={p.siteId}
          onChange={(k) => p.onSiteChange(k == null || k === ALL_SITES ? null : String(k))}
          isClearable
          isDisabled={sortedSites.length === 0}
          startContent={<MapPin size={13} className="text-default-400" />}
          className="w-full"
        >
          {[
            <SelectItem key={ALL_SITES} id={ALL_SITES} textValue="All sites">
              All sites
            </SelectItem>,
            ...sortedSites.map((s) => (
              <SelectItem key={s.id} id={s.id} textValue={s.name}>
                {s.name}
              </SelectItem>
            )),
          ]}
        </SelectInput>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {p.siteId && p.scopedCount === 0 ? (
          // Empty because of the scope, not because there are no VIPs: say
          // which site, and offer the way out.
          <EmptyState
            icon={<MapPin size={24} />}
            title={scopeName ? `No VIPs in ${scopeName}` : "No VIPs in this site"}
            description={scopeName ? "No VIP lives on this site's networks." : "This site no longer exists."}
            action={{ label: "Show all sites", icon: <Layers size={14} />, onClick: () => p.onSiteChange(null) }}
            className="py-12"
          />
        ) : groups.length === 0 && p.search.trim() ? (
          <NoMatches plural="VIPs" hint="Nothing matches this search." onClear={() => p.onSearch("")} clearLabel="Clear search" className="py-12" />
        ) : groups.length === 0 ? (
          <p className="flex items-center gap-2 px-4 py-6 text-sm text-default-400">
            <Waypoints size={14} aria-hidden /> No VIPs yet.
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
                                to={p.vipHref(v.id)}
                                aria-current={v.id === p.selectedId ? "page" : undefined}
                                className={cn(
                                  "block border-l-2 py-2 pl-[30px] pr-4 transition-colors focus-visible:outline-none focus-visible:bg-foreground/[0.04]",
                                  v.id === p.selectedId ? "border-primary bg-primary/[0.09]" : "border-transparent hover:bg-foreground/[0.02]"
                                )}
                              >
                                <span className="flex items-center gap-2">
                                  <span className="font-mono text-[13.5px] font-medium text-vip-fg">{v.ip}</span>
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
