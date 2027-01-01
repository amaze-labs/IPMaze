import { repeatedSubnets } from "@/lib/networks";
import { useNetworkPlace } from "@/lib/useNetworkPlace";
import { isCloudKind } from "@/lib/cloud";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Boxes,
  CornerDownLeft,
  GitCommitHorizontal,
  MapPin,
  Network as NetworkIcon,
  NotebookText,
  Router,
  Search,
  Server,
  Tag,
  Waypoints,
  Wifi as WifiIcon,
  X,
} from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { listSites, listSitesOverview, SITES_OVERVIEW_KEY } from "@/api/endpoints/sites";
import { listNetworks } from "@/api/endpoints/networks";
import type { Network } from "@/api/schemas";
import { listHostsOverview } from "@/api/endpoints/hosts";
import { APPLIANCES_OVERVIEW_KEY, listAppliancesOverview } from "@/api/endpoints/appliances";
import { IN_LINE_OVERVIEW_KEY, listInLineOverview } from "@/api/endpoints/inLineDevices";
import { listVips } from "@/api/endpoints/vips";
import { listClusters } from "@/api/endpoints/clusters";
import { listWifis } from "@/api/endpoints/wifis";
import { listLabels } from "@/api/endpoints/labels";
import { KIND_ICON as APPLIANCE_ICON, KIND_LABEL as APPLIANCE_LABEL } from "@/components/appliances/parts";
import { eyebrow } from "@/components/common/Section";
import { IN_LINE_ICON, inLineKind } from "@/components/inLine/parts";
import { usePages } from "@/components/pages/usePages";
import { Modal } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";
import { ipInCidr, looksLikeIp } from "@/lib/ip";
import { normalizeMac } from "@/lib/hostSearch";
import { applianceSearchFields, hostSearchFields, matchesSearch } from "@/lib/inventorySearch";
import { addressContains } from "@/lib/publicAddresses";
import { findPublicAddress, findSitesForIp } from "@/lib/siteSearch";
import { uplinkKind } from "@/lib/uplinks";
import { inLineSearchFields } from "@/lib/inLine";
import { lineWith } from "@/lib/pageText";
import { siteLabel } from "@/lib/siteEmoji";

/**
 * Global search palette — opened by pressing `/` anywhere in the app
 * or by clicking the search-trigger in the sidebar.
 *
 * Searches every resource type and groups results by category so the
 * distinction stays clear. Every result opens its own page (a split
 * view selects it). A host matches on its hostname, its description
 * and the IPs of its interfaces, read off the hosts overview (the
 * Hosts page's cache).
 *
 * The ONE search of the app (#206): the pages have no field of their own.
 * The current page's group comes first (`groupOrder`), and an address
 * finds the network holding it and the site owning it — the lookups the
 * Networks and Sites fields used to do. A public address (#610) opens the
 * machine that has it, else its site.
 */

interface GlobalSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type Kind =
  | "site"
  | "network"
  | "host"
  | "appliance"
  | "in-line-device"
  | "vip"
  | "cluster"
  | "wifi"
  | "label"
  | "page";

interface SearchHit {
  kind: Kind;
  id: string;
  /** Primary text shown on the row. */
  primary: string;
  /** Mono for an address or a hostname-like name; a site or a label
   *  name is prose and stays sans. */
  mono: boolean;
  /** Optional secondary line (description, IP, subnet…); an address in
   *  it wraps itself in `font-mono`. */
  secondary?: ReactNode;
  /** The row's icon when it is not the category's (an appliance's kind). */
  icon?: typeof Search;
  /** Where to navigate when this row is picked. */
  to: string;
}

/** Category colours are fixed: appliance and VIP keep their entity
 *  colours, every other kind is neutral. Never the accent. */
const KIND_META: Record<
  Kind,
  { label: () => string; icon: typeof Search; tint?: string }
> = {
  site: { label: () => i18n.t("common:entities.sites"), icon: MapPin },
  network: { label: () => i18n.t("common:entities.networks"), icon: NetworkIcon },
  host: { label: () => i18n.t("common:entities.hosts"), icon: Server },
  appliance: { label: () => i18n.t("common:entities.appliances"), icon: Router, tint: "text-appliance-fg" },
  "in-line-device": { label: () => i18n.t("common:entities.in_line_devices"), icon: GitCommitHorizontal },
  vip: { label: () => i18n.t("common:entities.vips"), icon: Waypoints, tint: "text-vip-fg" },
  cluster: { label: () => i18n.t("common:entities.clusters"), icon: Boxes },
  wifi: { label: () => i18n.t("layout:search.wifis"), icon: WifiIcon },
  label: { label: () => i18n.t("common:entities.labels"), icon: Tag },
  page: { label: () => i18n.t("common:entities.documentation"), icon: NotebookText },
};

const Mono = ({ children }: { children: ReactNode }) => <span className="font-mono">{children}</span>;
const MONO = { mono: <span className="font-mono" /> };

/** The category a route is the page of, if any (`/vips/…` → `vip`). */
const ROUTE_KIND: Record<string, Kind> = {
  sites: "site",
  networks: "network",
  hosts: "host",
  appliances: "appliance",
  "in-line-devices": "in-line-device",
  vips: "vip",
  clusters: "cluster",
  wifis: "wifi",
  labels: "label",
  pages: "page",
};

/** The usual order, with the current page's category first (#206). */
function groupOrder(pathname: string): Kind[] {
  const here = ROUTE_KIND[pathname.split("/")[1] ?? ""];
  return here ? [here, ...KIND_ORDER.filter((k) => k !== here)] : KIND_ORDER;
}

/** Order in which categories appear in the result list. */
const KIND_ORDER: Kind[] = [
  "site",
  "network",
  "host",
  "appliance",
  "in-line-device",
  "vip",
  "cluster",
  "wifi",
  "label",
  "page",
];

/** Hard cap on rows per category to keep the palette scannable; the
 *  global cap across all groups is enforced separately. */
const PER_GROUP_LIMIT = 8;

export function GlobalSearchModal({ isOpen, onClose }: GlobalSearchModalProps) {
  const { t } = useTranslation(["layout", "common"]);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const order = useMemo(() => groupOrder(pathname), [pathname]);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Fetch every resource type. Cached app-wide, so opening the palette
  // doesn't trigger network traffic if the user has already browsed
  // those pages.
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: listSites,
    enabled: isOpen,
  });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
    enabled: isOpen,
  });
  const placeOf = useNetworkPlace(isOpen);
  // Where the public addresses are (#610).
  const overviewsQuery = useQuery({
    queryKey: SITES_OVERVIEW_KEY,
    queryFn: listSitesOverview,
    enabled: isOpen,
  });
  // The overview, not /api/hosts: it carries the interfaces (so a host
  // is found by IP) and it is the Hosts page's cache.
  const hostsQuery = useQuery({
    queryKey: ["hosts", "overview"],
    queryFn: listHostsOverview,
    enabled: isOpen,
  });
  const appliancesQuery = useQuery({
    queryKey: APPLIANCES_OVERVIEW_KEY,
    queryFn: listAppliancesOverview,
    enabled: isOpen,
  });
  const inLineQuery = useQuery({
    queryKey: IN_LINE_OVERVIEW_KEY,
    queryFn: listInLineOverview,
    enabled: isOpen,
  });
  const vipsQuery = useQuery({
    queryKey: ["vips"],
    queryFn: listVips,
    enabled: isOpen,
  });
  const clustersQuery = useQuery({
    queryKey: ["clusters"],
    queryFn: listClusters,
    enabled: isOpen,
  });
  const wifisQuery = useQuery({
    queryKey: ["wifis"],
    queryFn: listWifis,
    enabled: isOpen,
  });
  const labelsQuery = useQuery({
    queryKey: ["labels"],
    queryFn: listLabels,
    enabled: isOpen,
  });
  const pagesQuery = usePages(isOpen);

  // Reset query state every time the palette opens — old queries
  // shouldn't linger after Esc-then-/.
  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setActiveIdx(0);
      // Autofocus after the modal animation has placed the input.
      const t = setTimeout(() => inputRef.current?.focus(), 50);
      return () => clearTimeout(t);
    }
  }, [isOpen]);

  // ---- build hits ---------------------------------------------------
  const groups: Record<Kind, SearchHit[]> = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = (haystack: (string | null | undefined)[]) => {
      if (!q) return true;
      return haystack.some((s) => s && s.toLowerCase().includes(q));
    };

    const out: Record<Kind, SearchHit[]> = {
      site: [],
      network: [],
      host: [],
      appliance: [],
      "in-line-device": [],
      vip: [],
      cluster: [],
      wifi: [],
      label: [],
      page: [],
    };

    // An address: the network holding it, and the site that owns it
    // (network first, then its public addresses).
    const ip = looksLikeIp(query.trim()) ? query.trim() : null;
    const overviews = overviewsQuery.data ?? [];
    const sites = sitesQuery.data ?? [];
    const overviewBySite = new Map(overviews.map((o) => [o.site_id, o]));

    // A public address a machine has opens that machine. A subnet around it
    // says less than the machine whose own IP it is.
    const found = ip ? findPublicAddress(ip, overviews) : null;
    const around = !!ip && !!found?.row && !addressContains(ip, found.row.address);
    const own = [...(hostsQuery.data ?? []).flatMap((h) => h.interfaces), ...(vipsQuery.data ?? [])].some((x) => x.ip === ip);
    const holder = around && own ? null : (found?.row?.holder ?? null);
    if (holder) {
      const site = sites.find((x) => x.id === (holder.site_id ?? found!.siteId));
      const kind = holder.kind === "vip" ? "vip" : "host";
      const id = holder.kind === "vip" ? holder.id : holder.host_id!;
      out[kind].push({
        kind,
        id,
        primary: holder.name,
        mono: true,
        secondary: <Trans t={t} i18nKey="search.publicOf" values={{ ip, site: site?.name }} components={MONO} />,
        to: `/${kind}s/${id}`,
      });
    }

    const networks = networksQuery.data ?? [];
    const repeated = repeatedSubnets(networks);
    // At one site, a subnet it has twice is told by its virtual network.
    const inSite = (n: Network) => {
      const vnet = repeated.get(n.id) === "here" ? placeOf({ ...n, site_id: null }) : undefined;
      return vnet ? `${n.subnet} (${vnet})` : n.subnet;
    };
    const owners = ip ? findSitesForIp(ip, sites, networks, overviews) : [];
    // With a machine to open, the site is not a hit for its public address.
    const siteHits = owners.filter((o) => !(o.public && holder));
    for (const siteHit of siteHits) {
      const row = siteHit.public?.row;
      const line = row && overviewBySite.get(siteHit.site.id)?.uplinks.find((u) => u.id === row.listed_uplink_id);
      out.site.push({
        kind: "site",
        id: siteHit.site.id,
        primary: siteLabel(siteHit.site),
        mono: false,
        secondary: siteHit.networks ? (
          <Trans t={t} i18nKey="search.ownsIn" values={{ ip, subnet: siteHit.networks.map(inSite).join(", ") }} components={MONO} />
        ) : (
          <Trans
            t={t}
            i18nKey={line ? "search.publicLine" : row ? "search.publicFree" : "search.publicSeen"}
            values={{ ip, line: line ? (line.carrier ?? uplinkKind(line)) : "" }}
            components={MONO}
          />
        ),
        to: `/sites/${siteHit.site.id}`,
      });
    }
    for (const s of sites) {
      if (siteHits.some((h) => h.site.id === s.id)) continue;
      const overview = overviewBySite.get(s.id);
      const main = overview?.main_public_address;
      // Also by an address recorded there that nobody has (#610); one a
      // machine has is found as that machine.
      const free = overview?.public_addresses.find((r) => r.id && !r.holder && matches([r.address]))?.address;
      const byMain = matches([s.name, s.description, main]);
      if (byMain || free) {
        const address = byMain ? main : free;
        out.site.push({
          kind: "site",
          id: s.id,
          primary: siteLabel(s),
          mono: false,
          secondary: address ? <Mono>{address}</Mono> : s.description ?? undefined,
          to: `/sites/${s.id}`,
        });
      }
    }
    for (const n of networks) {
      const place = repeated.has(n.id) ? placeOf(n) : undefined;
      const holds = !!ip && ipInCidr(ip, n.subnet);
      if (matches([n.subnet, n.gateway, String(n.vlan ?? "")]) || holds) {
        out.network.push({
          kind: "network",
          id: n.id,
          primary: n.subnet,
          mono: true,
          secondary:
            holds || place || n.vlan != null || n.gateway ? (
              <>
                {place}
                {place && (holds || n.vlan != null || n.gateway) && " · "}
                {holds ? (
                  <Trans
                    t={t}
                    i18nKey={n.vlan != null ? "search.holdsVlan" : "search.holds"}
                    values={{ ip, vlan: n.vlan }}
                    components={MONO}
                  />
                ) : (
                  <>
                    {n.vlan != null && t("search.vlan", { vlan: n.vlan })}
                    {n.vlan != null && n.gateway && " · "}
                    {n.gateway && <Trans t={t} i18nKey="search.gateway" values={{ gateway: n.gateway }} components={MONO} />}
                  </>
                )}
              </>
            ) : undefined,
          // found by an address: the network page points at it (#206)
          to: holds ? `/networks/${n.id}?ip=${encodeURIComponent(ip!)}` : `/networks/${n.id}`,
        });
      }
    }
    // Hosts and appliances match as their list pages' search does.
    const siteName = new Map(sites.map((s) => [s.id, s.name]));
    const mac = normalizeMac(query);
    for (const h of hostsQuery.data ?? []) {
      // Only the first ones are shown: with thousands of hosts, going through
      // them all blocked the page, the palette closed included (#615).
      if (out.host.length >= PER_GROUP_LIMIT) break;
      if (out.host.some((hit) => hit.id === h.id)) continue;
      const ips = h.interfaces.flatMap((i) => (i.ip ? [i.ip] : []));
      const macHit = mac ? h.interfaces.find((i) => i.mac && normalizeMac(i.mac) === mac) : undefined;
      if (matchesSearch(query, hostSearchFields(h, h.site_id ? siteName.get(h.site_id) : undefined))) {
        // Found by an address: show that one, it is what was asked for.
        const hitIp = q ? ips.find((ip) => ip.toLowerCase().includes(q)) : undefined;
        const shownIp = hitIp ?? (h.description ? undefined : ips[0]);
        out.host.push({
          kind: "host",
          id: h.id,
          primary: h.hostname,
          mono: true,
          secondary: macHit ? (
            <>
              <Mono>{macHit.mac}</Mono> · {macHit.label}
            </>
          ) : shownIp ? (
            <Mono>{shownIp}</Mono>
          ) : (
            h.description ?? t(`search.hostKinds.${h.kind}`)
          ),
          to: `/hosts/${h.id}`,
        });
      }
    }
    for (const a of appliancesQuery.data ?? []) {
      const kindLabel = APPLIANCE_LABEL[a.kind];
      const ips = [a.management_ip, ...a.addresses.map((x) => x.ip), ...a.public_addresses.map((x) => x.address), ...(a.ranges ?? [])].filter((ip): ip is string => !!ip);
      if (matches([kindLabel]) || matchesSearch(query, applianceSearchFields(a, siteName.get(a.site_id)))) {
        // Found by an address (#624): show that one, as for a host.
        const shownIp = (q ? ips.find((ip) => ip.toLowerCase().includes(q)) : undefined) ?? ips[0];
        out.appliance.push({
          kind: "appliance",
          id: a.id,
          primary: a.name,
          mono: true,
          icon: APPLIANCE_ICON[a.kind],
          secondary: (
            <>
              {kindLabel} · {shownIp ? <Mono>{shownIp}</Mono> : a.model ?? (isCloudKind(a.kind) ? "" : t("search.noManagementIp"))}
            </>
          ),
          to: `/appliances/${a.id}`,
        });
      }
    }
    for (const d of inLineQuery.data ?? []) {
      const kind = inLineKind(d.kind);
      if (matches([kind]) || matchesSearch(query, inLineSearchFields(d, siteName.get(d.site_id)))) {
        out["in-line-device"].push({
          kind: "in-line-device",
          id: d.id,
          primary: d.name,
          mono: true,
          icon: IN_LINE_ICON[d.kind],
          secondary: [kind, d.model ?? siteName.get(d.site_id)].filter(Boolean).join(" · "),
          to: `/in-line-devices/${d.id}`,
        });
      }
    }
    for (const v of vipsQuery.data ?? []) {
      if (out.vip.some((hit) => hit.id === v.id)) continue;
      if (matches([v.hostname, v.ip, v.description])) {
        out.vip.push({
          kind: "vip",
          id: v.id,
          primary: v.hostname,
          mono: true,
          secondary: <Mono>{v.ip}</Mono>,
          to: `/vips/${v.id}`,
        });
      }
    }
    for (const c of clustersQuery.data ?? []) {
      if (matches([c.name, c.description])) {
        out.cluster.push({
          kind: "cluster",
          id: c.id,
          primary: c.name,
          mono: true,
          secondary: c.description ?? undefined,
          to: `/clusters/${c.id}`,
        });
      }
    }
    for (const w of wifisQuery.data ?? []) {
      if (matches([w.ssid, w.description, w.security, w.band])) {
        out.wifi.push({
          kind: "wifi",
          id: w.id,
          primary: w.ssid,
          mono: true,
          secondary: [w.security, w.band].filter(Boolean).join(" · ") ||
            w.description ||
            undefined,
          to: `/wifis/${w.id}`,
        });
      }
    }
    for (const l of labelsQuery.data ?? []) {
      if (matches([l.name, l.description])) {
        out.label.push({
          kind: "label",
          id: l.id,
          primary: l.name,
          mono: false,
          secondary: l.description ?? undefined,
          to: `/labels/${l.id}`,
        });
      }
    }

    // By title, or by a line of the text: that line says why it is here (#639).
    for (const p of pagesQuery.data ?? []) {
      if (out.page.length >= PER_GROUP_LIMIT) break;
      const line = q ? lineWith(p, q) : null;
      if (matches([p.title]) || line) {
        out.page.push({ kind: "page", id: p.id, primary: p.title, mono: false, secondary: line ?? undefined, to: `/pages/${p.id}` });
      }
    }

    // Cap each group to keep the palette tidy.
    for (const k of KIND_ORDER) {
      out[k] = out[k].slice(0, PER_GROUP_LIMIT);
    }
    return out;
  }, [
    query,
    sitesQuery.data,
    overviewsQuery.data,
    networksQuery.data,
    placeOf,
    hostsQuery.data,
    appliancesQuery.data,
    inLineQuery.data,
    vipsQuery.data,
    clustersQuery.data,
    wifisQuery.data,
    labelsQuery.data,
    pagesQuery.data,
    t,
  ]);

  // Flat list of hits in display order — used for keyboard navigation.
  const flatHits = useMemo(() => {
    const arr: SearchHit[] = [];
    for (const k of order) arr.push(...groups[k]);
    return arr;
  }, [groups, order]);

  // Keep activeIdx in range when the list shrinks.
  useEffect(() => {
    if (activeIdx >= flatHits.length) setActiveIdx(0);
  }, [flatHits.length, activeIdx]);

  const totalCount = flatHits.length;

  // The card has a fixed height: keep the row the arrows reach in view.
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeIdx]);

  const pickHit = (hit: SearchHit) => {
    onClose();
    navigate(hit.to);
  };

  // Keyboard nav: ArrowDown / ArrowUp / Enter / Escape are handled at
  // the input level (input is the focused element while the palette is
  // open). We deliberately don't use a global listener inside the
  // modal because HeroUI's Modal already traps focus to the modal.
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (totalCount > 0) setActiveIdx((i) => (i + 1) % totalCount);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (totalCount > 0)
        setActiveIdx((i) => (i - 1 + totalCount) % totalCount);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const hit = flatHits[activeIdx];
      if (hit) pickHit(hit);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      aria-label={t("search.title")}
      hideCloseButton
      // A fixed height from `sm` up: the centred card must not jump while
      // the result list grows and shrinks under the typing.
      size="search"
      className="sm:h-[min(560px,80vh)]"
    >
      {/* Input row */}
      <div className="flex shrink-0 items-center gap-3 px-(--modal-edge) pt-safe-modal sm:!pt-4 pb-3 border-b border-foreground/[0.06]">
        <Search size={18} className="text-default-400 shrink-0" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t("search.placeholder")}
          aria-label={t("common:actions.search")}
          className="flex-1 min-w-0 bg-transparent outline-none text-base text-foreground placeholder:text-default-500"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck="false"
          autoFocus
        />
        <kbd className="hidden sm:inline-flex items-center justify-center h-6 px-2 rounded-md bg-foreground/[0.06] border border-foreground/[0.10] text-[10px] font-mono uppercase tracking-wider text-default-500">
          Esc
        </kbd>
        <button
          type="button"
          aria-label={t("search.close")}
          onClick={onClose}
          className="sm:hidden -me-[13px] w-10 h-10 rounded-full flex items-center justify-center text-default-400 hover:text-foreground hover:bg-foreground/[0.06] transition-colors"
        >
          <X size={14} strokeWidth={1.75} />
        </button>
      </div>

      {/* Results */}
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-2 pb-safe-modal sm:!pb-2">
        {totalCount === 0 ? (
          <div className="px-5 py-10 text-center text-sm text-default-500">
            {query.trim() ? t("search.noMatches") : t("search.startTyping")}
          </div>
        ) : (
          <>
            {order.map((kind) => {
              const hits = groups[kind];
              if (hits.length === 0) return null;
              const meta = KIND_META[kind];
              const KindIcon = meta.icon;
              return (
                <div key={kind} className="mb-2 last:mb-0">
                  <div className="flex items-center gap-2 px-5 pt-2 pb-1.5">
                    <KindIcon size={11} className={meta.tint ?? "text-default-400"} />
                    <h3 className={eyebrow}>{meta.label()}</h3>
                    <span className="text-[10px] font-mono text-default-500">
                      {hits.length}
                    </span>
                  </div>
                  <ul>
                    {hits.map((hit) => {
                      const idx = flatHits.indexOf(hit);
                      const isActive = idx === activeIdx;
                      const RowIcon = hit.icon ?? KindIcon;
                      return (
                        <li key={`${hit.kind}:${hit.id}`}>
                          <button
                            type="button"
                            onClick={() => pickHit(hit)}
                            onMouseEnter={() => setActiveIdx(idx)}
                            data-active={isActive || undefined}
                            className={cn(
                              "w-full text-left px-5 py-2 flex items-center gap-3 transition-colors",
                              isActive
                                ? "bg-foreground/[0.06]"
                                : "hover:bg-foreground/[0.03]"
                            )}
                          >
                            <RowIcon
                              size={14}
                              className={cn(
                                "shrink-0",
                                meta.tint ?? (isActive ? "text-foreground" : "text-default-400")
                              )}
                            />
                            <div className="min-w-0 flex-1">
                              <div className={cn("text-sm text-foreground truncate", hit.mono && "font-mono")}>
                                {hit.primary}
                              </div>
                              {hit.secondary ? (
                                <div className="text-[11px] text-default-500 truncate">
                                  {hit.secondary}
                                </div>
                              ) : null}
                            </div>
                            {isActive && (
                              <CornerDownLeft
                                size={12}
                                className="text-default-400 shrink-0"
                              />
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </>
        )}
      </div>

      {/* Footer hint strip: keyboard hints, so not on a phone. */}
      <div className="hidden sm:flex shrink-0 items-center justify-between gap-3 px-5 py-2 border-t border-foreground/[0.06] bg-foreground/[0.02]">
        <div className="flex items-center gap-3 text-[10px] text-default-500 font-medium">
          <span className="inline-flex items-center gap-1">
            <kbd className="inline-flex items-center justify-center h-5 px-1.5 rounded bg-foreground/[0.06] border border-foreground/[0.10] font-mono">
              ↑↓
            </kbd>
            {t("search.navigate")}
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="inline-flex items-center justify-center h-5 px-1.5 rounded bg-foreground/[0.06] border border-foreground/[0.10] font-mono">
              ↵
            </kbd>
            {t("search.open")}
          </span>
        </div>
        <span className="text-[10px] font-mono text-default-500 tabular-nums">
          {t("search.results", { count: totalCount })}
        </span>
      </div>
    </Modal>
  );
}
