import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDownUp, ChevronDown, Layers, MapPin, Network as NetworkIcon, Plus, Search, SearchX } from "lucide-react";

import type { Network, NetworkAddress, NetworkUsage, Site, Wifi } from "@/api/schemas";
import { EmptyState } from "@/components/common/EmptyState";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";
import { networkSearchText } from "@/lib/networks";
import type { Supernet } from "@/lib/overlaySupernets";
import { ipToInt, parseSubnet, type ParsedSubnet } from "@/lib/subnet";
import { aggregateUsage, utilizationPercent } from "@/lib/utilization";
import { cn } from "@/lib/utils";

import { NetworkListRow } from "./NetworkListRow";

export type NetworkSort = "site" | "prefix" | "vlan" | "utilization";

export interface IpSearchHit {
  ip: string;
  network: Network | null;          // null = no network contains it
  address: NetworkAddress | null;   // owner row when known (page fills it from the addresses query)
  pending?: boolean;                // the network's addresses are still loading: owner unknown yet
  failed?: boolean;                 // the addresses query failed: owner unknown, and it says so
}

export interface NetworkListPaneProps {
  networks: Network[];              // already site-scoped by the page
  sites: Site[];
  wifis: Wifi[];                    // the SSID a network carries is searchable text
  usageById: Map<string, NetworkUsage>;
  supernets: Supernet[];
  advertisedIds: Set<string>;
  overlayIds: Set<string>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  search: string;
  onSearchChange: (q: string) => void;
  searchHit: IpSearchHit | null;
  sort: NetworkSort;
  onSortChange: (s: NetworkSort) => void;
  /** The `?site=` scope: null ⇒ every site. The picker writes it back. */
  siteId: string | null;
  onSiteChange: (siteId: string | null) => void;
  totalSites: number;
  canWrite: boolean;
  onAdd: () => void;
  onAddHostAt: (network: Network, ip: string | null) => void;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
}

const SORT_OPTIONS: { id: NetworkSort; label: string }[] = [
  { id: "site", label: "Site, then prefix" },
  { id: "prefix", label: "Prefix" },
  { id: "vlan", label: "VLAN" },
  { id: "utilization", label: "Utilization" },
];

const KIND_LABEL: Record<NetworkAddress["kind"], string> = {
  host: "host",
  vip: "VIP",
  appliance: "appliance",
  gateway: "gateway",
  reserved: "reserved",
};

type Item =
  | { type: "supernet"; supernet: Supernet; count: number }
  | { type: "row"; network: Network; nested: boolean };

interface Group {
  siteId: string;
  name: string;
  total: number;
  percent: number;
  items: Item[];
}

const KEY_MOVES: Record<string, "next" | "prev" | "first" | "last"> = {
  ArrowDown: "next",
  ArrowUp: "prev",
  Home: "first",
  End: "last",
};

/** The picker's "every site" item: never a real site id (those are UUIDs). */
const ALL_SITES = "__all__";

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });

export function NetworkListPane({
  networks,
  sites,
  wifis,
  usageById,
  supernets,
  advertisedIds,
  overlayIds,
  selectedId,
  onSelect,
  search,
  onSearchChange,
  searchHit,
  sort,
  onSortChange,
  siteId,
  onSiteChange,
  totalSites,
  canWrite,
  onAdd,
  onAddHostAt,
  searchInputRef,
}: NetworkListPaneProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());

  const siteScoped = siteId != null; // ⇒ one group, header hidden
  const siteById = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  const sortedSites = useMemo(() => [...sites].sort((a, b) => byName(a.name, b.name)), [sites]);
  const ssidById = useMemo(() => new Map(wifis.map((w) => [w.id, w.ssid])), [wifis]);
  const parsedById = useMemo(
    () => new Map<string, ParsedSubnet | null>(networks.map((n) => [n.id, parseSubnet(n.subnet)])),
    [networks]
  );

  // ---- filter: free text only. A dotted quad selects its network instead
  // (the page resolves it into `searchHit`), so the whole list stays visible.
  const query = search.trim().toLowerCase();
  const filtering = searchHit == null && query !== "";
  const visible = useMemo(() => {
    if (!filtering) return networks;
    const tokens = query.split(/\s+/);
    return networks.filter((n) => {
      // The detail header shows the SSID, so it is typeable here too.
      const hay = [networkSearchText(n, siteById.get(n.site_id)?.name), n.gateway, n.wifi_id && ssidById.get(n.wifi_id)]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [filtering, query, networks, siteById, ssidById]);

  // ---- layout: groups (site sort) or one flat, headerless group.
  const groups = useMemo(() => {
    // Numeric on the integer network address, then prefix length; IPv6 (no
    // parse) after every IPv4 network, in natural string order.
    const byPrefix = (a: Network, b: Network) => {
      const pa = parsedById.get(a.id);
      const pb = parsedById.get(b.id);
      if (pa && pb) return pa.startInt - pb.startInt || pa.prefix - pb.prefix;
      if (pa) return -1;
      if (pb) return 1;
      return a.subnet.localeCompare(b.subnet, undefined, { numeric: true });
    };

    let out: Group[];
    if (sort === "site") {
      const allBySite = new Map<string, Network[]>();
      for (const n of networks) {
        const list = allBySite.get(n.site_id) ?? [];
        list.push(n);
        allBySite.set(n.site_id, list);
      }
      const visibleBySite = new Map<string, Network[]>();
      for (const n of visible) {
        const list = visibleBySite.get(n.site_id) ?? [];
        list.push(n);
        visibleBySite.set(n.site_id, list);
      }

      out = [];
      // Empty sites (or sites the filter emptied) get no group at all.
      for (const [siteId, rows] of visibleBySite) {
        const all = allBySite.get(siteId) ?? rows;
        const usages = all.map((n) => usageById.get(n.id)).filter((u): u is NetworkUsage => u != null);
        const siteSupernets = supernets
          .filter((s) => s.siteId === siteId)
          .map((s) => ({ s, p: parseSubnet(s.subnet), ids: new Set(s.networkIds) }))
          .sort((a, b) => (a.p?.startInt ?? 0) - (b.p?.startInt ?? 0) || (a.p?.prefix ?? 0) - (b.p?.prefix ?? 0));

        // Nested supernets (10.0.0.0/8 around 10.10.0.0/16) both list the
        // inner networks: each network goes under the most specific supernet
        // that lists it, so it is rendered exactly once.
        const owner = new Map<string, string>();
        for (const n of rows) {
          let best: { key: string; prefix: number } | null = null;
          for (const { s, p, ids } of siteSupernets) {
            if (!ids.has(n.id)) continue;
            const prefix = p?.prefix ?? -1;
            if (!best || prefix > best.prefix) best = { key: s.key, prefix };
          }
          if (best) owner.set(n.id, best.key);
        }

        const items: Item[] = [];
        for (const { s } of siteSupernets) {
          const inside = rows.filter((n) => owner.get(n.id) === s.key).sort(byPrefix);
          if (inside.length === 0) continue;
          items.push({ type: "supernet", supernet: s, count: inside.length });
          for (const n of inside) items.push({ type: "row", network: n, nested: true });
        }
        for (const n of rows.filter((r) => !owner.has(r.id)).sort(byPrefix)) {
          items.push({ type: "row", network: n, nested: false });
        }

        out.push({
          siteId,
          name: siteById.get(siteId)?.name ?? "Unknown site",
          total: all.length,
          percent: aggregateUsage(usages).percent,
          items,
        });
      }
      out.sort((a, b) => byName(a.name, b.name));
    } else {
      const pct = (n: Network) => {
        const u = usageById.get(n.id);
        return u ? utilizationPercent(u) : -1;
      };
      const cmp =
        sort === "prefix"
          ? byPrefix
          : sort === "vlan"
            ? (a: Network, b: Network) => {
                if (a.vlan == null || b.vlan == null) {
                  if (a.vlan != null) return -1;
                  if (b.vlan != null) return 1;
                  return byPrefix(a, b);
                }
                return a.vlan - b.vlan || byPrefix(a, b);
              }
            : (a: Network, b: Network) => pct(b) - pct(a) || byPrefix(a, b);
      out = [
        {
          siteId: "",
          name: "",
          total: visible.length,
          percent: 0,
          items: [...visible].sort(cmp).map((network) => ({ type: "row" as const, network, nested: false })),
        },
      ];
    }
    return out;
  }, [sort, networks, visible, usageById, supernets, siteById, parsedById]);

  const showHeaders = sort === "site" && !siteScoped;
  // Keyboard order = what is on screen: collapsed groups contribute nothing.
  // Its own memo, so toggling a group does not regroup and resort the list.
  const order = useMemo(() => {
    const ids: string[] = [];
    for (const g of groups) {
      if (showHeaders && collapsed.has(g.siteId)) continue;
      for (const it of g.items) if (it.type === "row") ids.push(it.network.id);
    }
    return ids;
  }, [groups, showHeaders, collapsed]);
  const showSite = sort !== "site" && !siteScoped;
  const tabStopId = selectedId && order.includes(selectedId) ? selectedId : (order[0] ?? null);

  // A search hit inside a collapsed group opens that group.
  const hitSiteId = searchHit?.network?.site_id ?? null;
  const hitNetworkId = searchHit?.network?.id ?? null;
  useEffect(() => {
    if (!hitSiteId) return;
    setCollapsed((prev) => {
      if (!prev.has(hitSiteId)) return prev;
      const next = new Set(prev);
      next.delete(hitSiteId);
      return next;
    });
  }, [hitSiteId, hitNetworkId]);

  // Keep the selection on screen (deep link, search hit, sort change).
  useEffect(() => {
    if (!selectedId) return;
    rowRefs.current.get(selectedId)?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId, sort, hitNetworkId]);

  const toggleGroup = (siteId: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(siteId)) next.delete(siteId);
      else next.add(siteId);
      return next;
    });

  /** Moves the selection through the visible rows; `focus` follows it when
   *  the keyboard is already in the list (from the search box it stays put). */
  const move = (to: "next" | "prev" | "first" | "last", focus: boolean) => {
    if (order.length === 0) return;
    const i = selectedId ? order.indexOf(selectedId) : -1;
    let j: number;
    if (to === "first") j = 0;
    else if (to === "last") j = order.length - 1;
    else if (i < 0) j = to === "next" ? 0 : order.length - 1;
    else j = Math.max(0, Math.min(order.length - 1, i + (to === "next" ? 1 : -1)));
    const id = order[j];
    if (id !== selectedId) onSelect(id);
    const el = rowRefs.current.get(id);
    if (focus) el?.focus();
    else el?.scrollIntoView?.({ block: "nearest" });
  };

  // Enter / Space on a row are the native <button> click → onSelect.
  const onListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const to = KEY_MOVES[e.key];
    if (!to || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    move(to, true);
  };

  const onSearchKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    move(e.key === "ArrowDown" ? "next" : "prev", false);
  };

  const ipish = /^[\d.]+$/.test(search.trim());

  let body: ReactNode;
  if (networks.length === 0 && siteScoped) {
    // Empty because of the scope, not because there are no networks: say
    // which site, and offer the way out.
    const name = siteId ? siteById.get(siteId)?.name : undefined;
    body = (
      <EmptyState
        icon={<MapPin size={26} />}
        title={name ? `No networks in ${name}` : "No networks in this site"}
        description={
          name ? "The list is scoped to this site. Other sites may have some." : "This site no longer exists."
        }
        action={{ label: "Show all sites", onClick: () => onSiteChange(null), icon: <Layers size={16} /> }}
      />
    );
  } else if (networks.length === 0) {
    body = (
      <EmptyState
        icon={<NetworkIcon size={26} />}
        title="No networks yet"
        description={
          sites.length === 0
            ? "Create a site first: every network belongs to one."
            : "Add a network to start tracking its addresses."
        }
        action={canWrite && sites.length > 0 ? { label: "Add network", onClick: onAdd, icon: <Plus size={16} /> } : undefined}
      />
    );
  } else if (visible.length === 0) {
    body = (
      <EmptyState
        icon={<SearchX size={26} />}
        title="No networks match"
        description={`Nothing matches “${search.trim()}”. Try a prefix, a VLAN number, a site or a full IP address.`}
      />
    );
  } else {
    body = (
      <div role="listbox" aria-label="Networks" onKeyDown={onListKeyDown} className="pb-6 pt-1">
        {groups.map((g) => {
          const isCollapsed = showHeaders && collapsed.has(g.siteId);
          return (
            <div key={g.siteId || "all"} role="group" aria-label={showHeaders ? g.name : "Networks"} className="mb-1.5">
              {showHeaders && (
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
                  onClick={() => toggleGroup(g.siteId)}
                  className={cn(
                    "sticky top-0 z-10 flex w-full items-center gap-2 bg-content1 px-4 pb-1.5 pt-2.5 text-left",
                    "text-xs font-semibold text-default-500 transition-colors hover:text-foreground",
                    "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/50"
                  )}
                >
                  <ChevronDown
                    size={14}
                    aria-hidden
                    className={cn("shrink-0 text-default-400 transition-transform", isCollapsed && "-rotate-90")}
                  />
                  <span className="min-w-0 truncate">{g.name}</span>
                  <span className="ml-auto shrink-0 font-normal tabular-nums text-default-400">
                    {plural(g.total, "network")}, {g.percent}% used
                  </span>
                </button>
              )}
              {!isCollapsed &&
                g.items.map((it) =>
                  it.type === "supernet" ? (
                    <div
                      key={`super:${it.supernet.key}`}
                      title={`Advertised by ${it.supernet.overlayName}. Not a network: matched by containment.`}
                      className="mx-2 mt-1 flex cursor-default items-center gap-2 rounded-medium py-1.5 pl-2 pr-2 text-xs text-default-400"
                    >
                      <NetworkIcon size={13} aria-hidden className="shrink-0" />
                      <span className="font-mono tabular-nums text-default-500">{it.supernet.subnet}</span>
                      <span>supernet</span>
                      <span className="ml-auto min-w-0 truncate text-[11px] tabular-nums">
                        {it.count} inside · via {it.supernet.overlayName}
                      </span>
                    </div>
                  ) : (
                    <NetworkListRow
                      key={it.network.id}
                      ref={(el) => {
                        if (!el) return;
                        const id = it.network.id;
                        rowRefs.current.set(id, el);
                        return () => {
                          if (rowRefs.current.get(id) === el) rowRefs.current.delete(id);
                        };
                      }}
                      network={it.network}
                      usage={usageById.get(it.network.id)}
                      site={siteById.get(it.network.site_id)}
                      selected={it.network.id === selectedId}
                      tabStop={it.network.id === tabStopId}
                      showSite={showSite}
                      nested={it.nested}
                      advertised={advertisedIds.has(it.network.id)}
                      overlay={overlayIds.has(it.network.id)}
                      onSelect={() => onSelect(it.network.id)}
                      onAddHostAt={canWrite ? (ip) => onAddHostAt(it.network, ip) : undefined}
                    />
                  )
                )}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <section
      aria-label="Network list"
      className="flex h-full min-h-0 w-full flex-col bg-content1 md:w-[380px] md:shrink-0 md:border-r md:border-foreground/[0.06]"
    >
      <div className="shrink-0 border-b border-foreground/[0.06] px-4 pb-3 pt-4">
        <div className="mb-3 flex items-center gap-2">
          <h2 className="text-base font-semibold tracking-tight">Networks</h2>
          <span className="truncate text-xs tabular-nums text-default-400">
            {filtering
              ? `${visible.length.toLocaleString()} of ${networks.length.toLocaleString()}`
              : siteScoped
                ? plural(networks.length, "network") // the picker names the site
                : `${networks.length.toLocaleString()} in ${plural(totalSites, "site")}`}
          </span>
          <Button
            variant="outline"
            size="sm"
            className="ml-auto shrink-0"
            startContent={<Plus size={14} />}
            isDisabled={!canWrite || sites.length === 0}
            onPress={onAdd}
          >
            Add network
          </Button>
        </div>

        <TextInput
          ref={searchInputRef}
          aria-label="Search networks"
          placeholder="Search, or type an IP like 10.10.20.43"
          value={search}
          onValueChange={onSearchChange}
          onKeyDown={onSearchKeyDown}
          isClearable
          startContent={<Search size={16} />}
          endContent={
            search ? undefined : (
              <kbd className="hidden rounded-small border border-foreground/[0.1] px-1.5 font-mono text-[11px] text-default-400 md:inline">
                /
              </kbd>
            )
          }
          inputClassName={ipish ? "font-mono text-[13px] tabular-nums" : undefined}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />

        {searchHit && (
          <p aria-live="polite" className="px-0.5 pt-2 text-xs leading-relaxed text-default-400">
            <SearchAnswer hit={searchHit} canWrite={canWrite} onAddHostAt={onAddHostAt} />
          </p>
        )}

        <div className="mt-2.5 flex items-center gap-2">
          {/* The ?site= scope, visible and clearable. "All sites" is an item
              too, so clearing works from the list on a phone. */}
          <SelectInput
            aria-label="Filter by site"
            size="sm"
            placeholder="All sites"
            value={siteId}
            onChange={(k) => onSiteChange(k == null || k === ALL_SITES ? null : String(k))}
            isClearable
            isDisabled={sites.length === 0}
            startContent={<MapPin size={13} className="text-default-400" />}
            className="min-w-0 flex-1"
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
          <SelectInput
            aria-label="Sort networks"
            size="sm"
            value={sort}
            onChange={(k) => {
              if (k != null) onSortChange(String(k) as NetworkSort);
            }}
            startContent={<ArrowDownUp size={13} className="text-default-400" />}
            className="w-[168px] shrink-0"
          >
            {SORT_OPTIONS.map((o) => (
              <SelectItem key={o.id} id={o.id} textValue={o.label}>
                {o.label}
              </SelectItem>
            ))}
          </SelectInput>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {body}
      </div>
    </section>
  );
}

/** The one-line answer under the search box for a dotted-quad query. */
function SearchAnswer({
  hit,
  canWrite,
  onAddHostAt,
}: {
  hit: IpSearchHit;
  canWrite: boolean;
  onAddHostAt: (network: Network, ip: string | null) => void;
}) {
  const ip = <span className="font-mono font-medium tabular-nums text-foreground">{hit.ip}</span>;
  const net = hit.network;
  if (!net) {
    return (
      <>
        {ip} <span className="text-warning">is not in any network</span>
      </>
    );
  }

  const where = (
    <>
      {net.description && <span className="font-medium text-foreground">{net.description}</span>}
      {net.description && " "}
      <span className="font-mono tabular-nums text-default-500">{net.subnet}</span>
    </>
  );

  const a = hit.address;
  if (a) {
    const who =
      a.kind === "reserved" ? (
        (a.label ?? "reserved")
      ) : (
        <>
          {KIND_LABEL[a.kind]}
          {a.hostname && (
            <>
              {" "}
              <span className="font-medium text-foreground">{a.hostname}</span>
            </>
          )}
          {a.interface && (
            <>
              {" on "}
              <span className="font-mono text-default-500">{a.interface}</span>
            </>
          )}
          {a.gateway && a.kind !== "gateway" && " (gateway)"}
        </>
      );
    return (
      <>
        {ip} is in {where}, {who}
      </>
    );
  }

  // Owner unknown until the network's addresses load: never call it free yet.
  if (hit.pending) {
    return (
      <>
        {ip} is in {where}, <span className="text-default-400">checking…</span>
      </>
    );
  }
  if (hit.failed) {
    return (
      <>
        {ip} is in {where}, <span className="text-warning">couldn't check the owner</span>
      </>
    );
  }

  // No owner row: answer what the network row alone can tell before calling
  // the address free.
  const n = ipToInt(hit.ip);
  const p = parseSubnet(net.subnet);
  const poolStart = net.dhcp_start ? ipToInt(net.dhcp_start) : Number.NaN;
  const poolEnd = net.dhcp_end ? ipToInt(net.dhcp_end) : Number.NaN;
  let status: string | null = null;
  if (p && p.hasNetworkAddress && n === p.startInt) status = "network address";
  else if (p && p.hasBroadcastAddress && n === p.endInt) status = "broadcast address";
  else if (net.gateway && net.gateway === hit.ip) status = "gateway";
  else if (!Number.isNaN(poolStart) && !Number.isNaN(poolEnd) && n >= poolStart && n <= poolEnd)
    status = "in the DHCP pool";

  if (status) {
    return (
      <>
        {ip} is in {where}, {status}
      </>
    );
  }
  return (
    <>
      {ip} is in {where}, <span className="text-success">free</span> ·{" "}
      <Button
        variant="ghost"
        size="sm"
        className="-my-1 h-6 min-h-0 px-2"
        isDisabled={!canWrite}
        onPress={() => onAddHostAt(net, hit.ip)}
      >
        Add host here
      </Button>
    </>
  );
}
