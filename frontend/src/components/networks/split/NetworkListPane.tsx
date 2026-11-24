import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDownUp, ChevronDown, Layers, MapPin, Network as NetworkIcon, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { SiteBand } from "@/components/common/SiteBand";
import { locale } from "@/i18n";

import type { Network, NetworkUsage, Overlay, Site } from "@/api/schemas";
import { EmptyState } from "@/components/common/EmptyState";
import { SplitListHead, listCount, splitListPane } from "@/components/common/SplitList";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem } from "@/components/ui/fields";
import { isMeshNetwork } from "@/lib/networks";
import { supernetOwners, type Supernet } from "@/lib/overlaySupernets";
import { parseSubnet, type ParsedSubnet } from "@/lib/subnet";
import { aggregateUsage, utilizationPercent } from "@/lib/utilization";
import { cn } from "@/lib/utils";

import { MeshListRow } from "./MeshListRow";
import { NetworkListRow } from "./NetworkListRow";

export type NetworkSort = "site" | "prefix" | "vlan" | "utilization";

export interface NetworkListPaneProps {
  networks: Network[];              // already site-scoped by the page
  sites: Site[];
  usageById: Map<string, NetworkUsage>;
  supernets: Supernet[];
  advertisedIds: Set<string>;
  overlayIds: Set<string>;
  /** A mesh range's owning overlay, by network id (#343). */
  meshOwners: Map<string, Overlay>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  sort: NetworkSort;
  onSortChange: (s: NetworkSort) => void;
  /** The `?site=` scope: null ⇒ every site. The picker writes it back. */
  siteId: string | null;
  onSiteChange: (siteId: string | null) => void;
  /** Every network, before the scope and the search. */
  totalNetworks: number;
  canWrite: boolean;
  onAdd: () => void;
  onAddHostAt: (network: Network, ip: string | null) => void;
}

const SORT_OPTIONS: NetworkSort[] = ["site", "prefix", "vlan", "utilization"];

type Item =
  | { type: "supernet"; supernet: Supernet; count: number }
  | { type: "row"; network: Network; nested: boolean }
  | { type: "mesh"; network: Network };

/** The group key of the site-less mesh networks (#343), never a site id:
 *  their own group, LAST whatever the sort, always with its header. */
const MESH_GROUP = "mesh";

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

const byName = (a: string, b: string) => a.localeCompare(b, locale(), { sensitivity: "base" });

export function NetworkListPane({
  networks,
  sites,
  usageById,
  supernets,
  advertisedIds,
  overlayIds,
  meshOwners,
  selectedId,
  onSelect,
  sort,
  onSortChange,
  siteId,
  onSiteChange,
  totalNetworks,
  canWrite,
  onAdd,
  onAddHostAt,
}: NetworkListPaneProps) {
  const { t } = useTranslation(["networks", "common"]);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());

  const siteScoped = siteId != null; // ⇒ one group, header hidden
  const siteById = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  const sortedSites = useMemo(() => [...sites].sort((a, b) => byName(a.name, b.name)), [sites]);
  const parsedById = useMemo(
    () => new Map<string, ParsedSubnet | null>(networks.map((n) => [n.id, parseSubnet(n.subnet)])),
    [networks]
  );

  // No text filter of its own (#206): the global search finds a network.
  const visible = networks;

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

    // A mesh VPN's range (#343) has no site and no place in a sort of site
    // networks: it goes in the Mesh group, appended after everything else.
    const siteVisible = visible.filter((n) => !isMeshNetwork(n));
    const meshVisible = visible.filter(isMeshNetwork);

    let out: Group[];
    if (sort === "site") {
      const groupOf = (n: Network) => n.site_id ?? "";
      const allBySite = new Map<string, Network[]>();
      for (const n of networks) {
        if (isMeshNetwork(n)) continue;
        const list = allBySite.get(groupOf(n)) ?? [];
        list.push(n);
        allBySite.set(groupOf(n), list);
      }
      const visibleBySite = new Map<string, Network[]>();
      for (const n of siteVisible) {
        const list = visibleBySite.get(groupOf(n)) ?? [];
        list.push(n);
        visibleBySite.set(groupOf(n), list);
      }

      out = [];
      // Empty sites (or sites the filter emptied) get no group at all.
      for (const [siteId, rows] of visibleBySite) {
        const all = allBySite.get(siteId) ?? rows;
        const usages = all.map((n) => usageById.get(n.id)).filter((u): u is NetworkUsage => u != null);
        const siteSupernets = supernets
          .filter((s) => s.siteId === siteId)
          .map((s) => ({ s, p: parseSubnet(s.subnet) }))
          .sort((a, b) => (a.p?.startInt ?? 0) - (b.p?.startInt ?? 0) || (a.p?.prefix ?? 0) - (b.p?.prefix ?? 0));

        // Nested supernets: each network under the most specific one.
        const owner = supernetOwners(rows, siteSupernets.map(({ s }) => s));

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
          name: siteById.get(siteId)?.name ?? t("list.unknownSite"),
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
      out =
        siteVisible.length === 0
          ? []
          : [
              {
                siteId: "",
                name: "",
                total: siteVisible.length,
                percent: 0,
                items: [...siteVisible].sort(cmp).map((network) => ({ type: "row" as const, network, nested: false })),
              },
            ];
    }
    if (meshVisible.length > 0) {
      const nameOf = (n: Network) => meshOwners.get(n.id)?.name ?? n.subnet;
      out.push({
        siteId: MESH_GROUP,
        name: t("list.meshGroup"),
        total: meshVisible.length,
        percent: 0,
        items: [...meshVisible]
          .sort((a, b) => byName(nameOf(a), nameOf(b)) || byPrefix(a, b))
          .map((network) => ({ type: "mesh" as const, network })),
      });
    }
    return out;
  }, [sort, networks, visible, usageById, supernets, siteById, parsedById, meshOwners, t]);

  const showHeaders = sort === "site" && !siteScoped;
  // The Mesh group says what it is in every sort and scope.
  const hasHeader = (g: Group) => showHeaders || g.siteId === MESH_GROUP;
  // Keyboard order = what is on screen: collapsed groups contribute nothing.
  // Its own memo, so toggling a group does not regroup and resort the list.
  const order = useMemo(() => {
    const ids: string[] = [];
    for (const g of groups) {
      if ((showHeaders || g.siteId === MESH_GROUP) && collapsed.has(g.siteId)) continue;
      for (const it of g.items) if (it.type !== "supernet") ids.push(it.network.id);
    }
    return ids;
  }, [groups, showHeaders, collapsed]);
  const showSite = sort !== "site" && !siteScoped;
  const tabStopId = selectedId && order.includes(selectedId) ? selectedId : (order[0] ?? null);

  // A selection inside a collapsed group (a deep link, a global search
  // hit) opens that group.
  const selectedNetwork = networks.find((n) => n.id === selectedId);
  const selectedSiteId = selectedNetwork
    ? isMeshNetwork(selectedNetwork)
      ? MESH_GROUP
      : selectedNetwork.site_id
    : null;
  useEffect(() => {
    if (!selectedSiteId) return;
    setCollapsed((prev) => {
      if (!prev.has(selectedSiteId)) return prev;
      const next = new Set(prev);
      next.delete(selectedSiteId);
      return next;
    });
  }, [selectedSiteId, selectedId]);

  // Keep the selection on screen (deep link, search hit, sort change).
  useEffect(() => {
    if (!selectedId) return;
    rowRefs.current.get(selectedId)?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId, sort]);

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


  let body: ReactNode;
  if (networks.length === 0 && siteScoped) {
    // Empty because of the scope, not because there are no networks: say
    // which site, and offer the way out.
    const name = siteId ? siteById.get(siteId)?.name : undefined;
    body = (
      <EmptyState
        icon={<MapPin size={26} />}
        title={name ? t("list.noneInSite", { site: name }) : t("list.noneInThisSite")}
        description={name ? t("list.scopedHint") : t("list.siteGone")}
        action={{ label: t("list.showAllSites"), onClick: () => onSiteChange(null), icon: <Layers size={16} /> }}
      />
    );
  } else if (networks.length === 0) {
    body = (
      <EmptyState
        icon={<NetworkIcon size={26} />}
        title={t("list.empty")}
        description={sites.length === 0 ? t("list.createSiteFirst") : t("list.addFirst")}
        action={canWrite && sites.length > 0 ? { label: t("list.add"), onClick: onAdd, icon: <Plus size={16} /> } : undefined}
      />
    );
  } else {
    body = (
      <div role="listbox" aria-label={t("common:entities.networks")} onKeyDown={onListKeyDown} className="pb-6 pt-1">
        {groups.map((g) => {
          const header = hasHeader(g);
          const isCollapsed = header && collapsed.has(g.siteId);
          return (
            <div
              key={g.siteId || "all"}
              role="group"
              aria-label={header ? g.name : t("common:entities.networks")}
              className="relative mb-1.5"
            >
              {showHeaders && g.siteId && g.siteId !== MESH_GROUP && <SiteBand color={siteById.get(g.siteId)?.color} />}
              {header && (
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
                    {g.siteId === MESH_GROUP
                      ? // Counted nowhere: a /10's percentage would say nothing.
                        t("list.meshSummary", { count: g.total })
                      : t("list.groupSummary", {
                          networks: t("common:counts.networks", { count: g.total }),
                          percent: g.percent,
                        })}
                  </span>
                </button>
              )}
              {!isCollapsed &&
                g.items.map((it) =>
                  it.type === "supernet" ? (
                    <div
                      key={`super:${it.supernet.key}`}
                      title={t("list.supernetTitle", { overlay: it.supernet.overlayName })}
                      className="mx-2 mt-1 flex cursor-default items-center gap-2 rounded-medium py-1.5 pl-2 pr-2 text-xs text-default-400"
                    >
                      <NetworkIcon size={13} aria-hidden className="shrink-0" />
                      <span className="font-mono tabular-nums text-default-500">{it.supernet.subnet}</span>
                      <span className="min-w-0 truncate">{t("list.supernet", { overlay: it.supernet.overlayName })}</span>
                      <span className="ml-auto shrink-0 text-[11px] tabular-nums">
                        {t("list.inside", { count: it.count })}
                      </span>
                    </div>
                  ) : it.type === "mesh" ? (
                    <MeshListRow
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
                      owner={meshOwners.get(it.network.id)}
                      selected={it.network.id === selectedId}
                      tabStop={it.network.id === tabStopId}
                      onSelect={() => onSelect(it.network.id)}
                    />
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
                      site={it.network.site_id ? siteById.get(it.network.site_id) : undefined}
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
    <section aria-label={t("listLabel")} className={splitListPane}>
      <div className="shrink-0 border-b border-foreground/[0.06] px-4 pb-3 pt-4">
        <SplitListHead
          className="mb-3"
          title={t("common:entities.networks")}
          count={listCount(visible.length, totalNetworks, siteScoped)}
          action={
            <Button
              variant="outline"
              size="sm"
              startContent={<Plus size={14} />}
              isDisabled={!canWrite || sites.length === 0}
              aria-label={t("list.add")}
              onPress={onAdd}
            >
              <span className="max-sm:hidden">{t("list.add")}</span>
            </Button>
          }
        />

        <div className="mt-2.5 flex items-center gap-2">
          {/* The ?site= scope, visible and clearable. "All sites" is an item
              too, so clearing works from the list on a phone. */}
          <SelectInput
            aria-label={t("list.filterSite")}
            size="sm"
            placeholder={t("list.allSites")}
            value={siteId}
            onChange={(k) => onSiteChange(k == null || k === ALL_SITES ? null : String(k))}
            isClearable
            isDisabled={sites.length === 0}
            startContent={<MapPin size={13} className="text-default-400" />}
            className="min-w-0 flex-1"
          >
            {[
              <SelectItem key={ALL_SITES} id={ALL_SITES} textValue={t("list.allSites")}>
                {t("list.allSites")}
              </SelectItem>,
              ...sortedSites.map((s) => (
                <SelectItem key={s.id} id={s.id} textValue={s.name}>
                  {s.name}
                </SelectItem>
              )),
            ]}
          </SelectInput>
          <SelectInput
            aria-label={t("list.sortAria")}
            size="sm"
            value={sort}
            onChange={(k) => {
              if (k != null) onSortChange(String(k) as NetworkSort);
            }}
            startContent={<ArrowDownUp size={13} className="text-default-400" />}
            className="w-[168px] shrink-0"
          >
            {SORT_OPTIONS.map((id) => (
              <SelectItem key={id} id={id} textValue={t(`list.sort.${id}`)}>
                {t(`list.sort.${id}`)}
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
