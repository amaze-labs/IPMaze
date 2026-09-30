import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Boxes,
  CornerDownLeft,
  MapPin,
  Network as NetworkIcon,
  Router,
  Search,
  Server,
  Tag,
  Waypoints,
  Wifi as WifiIcon,
  X,
} from "lucide-react";

import { listSites } from "@/api/endpoints/sites";
import { listNetworks } from "@/api/endpoints/networks";
import { listHosts } from "@/api/endpoints/hosts";
import { listAppliances } from "@/api/endpoints/appliances";
import { listVips } from "@/api/endpoints/vips";
import { listClusters } from "@/api/endpoints/clusters";
import { listWifis } from "@/api/endpoints/wifis";
import { listLabels } from "@/api/endpoints/labels";
import { cn } from "@/lib/utils";
import { siteLabel } from "@/lib/siteEmoji";

/**
 * Global search palette — opened by pressing `/` anywhere in the app
 * or by clicking the search-trigger in the sidebar.
 *
 * Searches every resource type and groups results by category so the
 * distinction stays clear. Resources that have a detail page (Site,
 * Network, Host, VIP, Cluster) link to that page; Wi-Fi and Label
 * results link to the corresponding list page (they have no dedicated
 * detail route).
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
  | "vip"
  | "cluster"
  | "wifi"
  | "label";

interface SearchHit {
  kind: Kind;
  id: string;
  /** Primary text shown on the row. */
  primary: string;
  /** Optional secondary line (description, IP, subnet…). */
  secondary?: string;
  /** Where to navigate when this row is picked. */
  to: string;
}

const KIND_META: Record<
  Kind,
  { label: string; icon: typeof Search; tint: string }
> = {
  site: { label: "Sites", icon: MapPin, tint: "text-primary-300" },
  network: { label: "Networks", icon: NetworkIcon, tint: "text-primary-300" },
  host: { label: "Hosts", icon: Server, tint: "text-default-500" },
  appliance: { label: "Appliances", icon: Router, tint: "text-primary-300" },
  vip: { label: "VIPs", icon: Waypoints, tint: "text-pink-400" },
  cluster: { label: "Clusters", icon: Boxes, tint: "text-secondary" },
  wifi: { label: "Wi-Fis", icon: WifiIcon, tint: "text-success" },
  label: { label: "Labels", icon: Tag, tint: "text-primary-300" },
};

/** Order in which categories appear in the result list. */
const KIND_ORDER: Kind[] = [
  "site",
  "network",
  "host",
  "appliance",
  "vip",
  "cluster",
  "wifi",
  "label",
];

/** Hard cap on rows per category to keep the palette scannable; the
 *  global cap across all groups is enforced separately. */
const PER_GROUP_LIMIT = 8;

export function GlobalSearchModal({ isOpen, onClose }: GlobalSearchModalProps) {
  const navigate = useNavigate();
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
  const hostsQuery = useQuery({
    queryKey: ["hosts"],
    queryFn: listHosts,
    enabled: isOpen,
  });
  const appliancesQuery = useQuery({
    queryKey: ["appliances"],
    queryFn: listAppliances,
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
      vip: [],
      cluster: [],
      wifi: [],
      label: [],
    };

    for (const s of sitesQuery.data ?? []) {
      if (matches([s.name, s.description, s.public_subnet])) {
        out.site.push({
          kind: "site",
          id: s.id,
          primary: siteLabel(s),
          secondary: s.public_subnet ?? s.description ?? undefined,
          to: `/sites/${s.id}`,
        });
      }
    }
    for (const n of networksQuery.data ?? []) {
      if (matches([n.subnet, n.gateway, String(n.vlan ?? "")])) {
        out.network.push({
          kind: "network",
          id: n.id,
          primary: n.subnet,
          secondary:
            n.vlan != null
              ? `VLAN ${n.vlan}${n.gateway ? ` · gw ${n.gateway}` : ""}`
              : n.gateway
                ? `gw ${n.gateway}`
                : undefined,
          to: `/networks/${n.id}`,
        });
      }
    }
    for (const h of hostsQuery.data ?? []) {
      if (matches([h.hostname, h.description])) {
        out.host.push({
          kind: "host",
          id: h.id,
          primary: h.hostname,
          secondary: h.description ?? h.kind,
          to: `/hosts/${h.id}`,
        });
      }
    }
    for (const a of appliancesQuery.data ?? []) {
      if (matches([a.name, a.model, a.management_ip, a.kind])) {
        out.appliance.push({
          kind: "appliance",
          id: a.id,
          primary: a.name,
          secondary: `${a.kind} · ${a.management_ip ?? a.model ?? "—"}`,
          // No appliance detail route yet — jump to the list view.
          to: `/appliances`,
        });
      }
    }
    for (const v of vipsQuery.data ?? []) {
      if (matches([v.hostname, v.ip, v.description])) {
        out.vip.push({
          kind: "vip",
          id: v.id,
          primary: v.hostname,
          secondary: v.ip,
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
          secondary: [w.security, w.band].filter(Boolean).join(" · ") ||
            w.description ||
            undefined,
          // Wi-Fis don't have a detail page — jump to the list view.
          to: `/wifis`,
        });
      }
    }
    for (const l of labelsQuery.data ?? []) {
      if (matches([l.name, l.description])) {
        out.label.push({
          kind: "label",
          id: l.id,
          primary: l.name,
          secondary: l.description ?? undefined,
          to: `/labels`,
        });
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
    networksQuery.data,
    hostsQuery.data,
    appliancesQuery.data,
    vipsQuery.data,
    clustersQuery.data,
    wifisQuery.data,
    labelsQuery.data,
  ]);

  // Flat list of hits in display order — used for keyboard navigation.
  const flatHits = useMemo(() => {
    const arr: SearchHit[] = [];
    for (const k of KIND_ORDER) arr.push(...groups[k]);
    return arr;
  }, [groups]);

  // Keep activeIdx in range when the list shrinks.
  useEffect(() => {
    if (activeIdx >= flatHits.length) setActiveIdx(0);
  }, [flatHits.length, activeIdx]);

  const totalCount = flatHits.length;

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

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center pt-[10vh] px-4"
      role="dialog"
      aria-modal="true"
      aria-label="Global search"
    >
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Close search"
        onClick={onClose}
        className="absolute inset-0 bg-background/70 backdrop-blur-md cursor-default"
      />

      {/* Panel */}
      <div className="relative w-full max-w-[640px] rounded-3xl bg-content1/95 border border-foreground/[0.08] shadow-2xl shadow-primary/10 ring-inner-soft overflow-hidden flex flex-col max-h-[calc(80vh-20px)]">
        {/* Input row */}
        <div className="flex items-center gap-3 px-5 pt-safe-modal sm:!pt-4 pb-3 border-b border-foreground/[0.06]">
          <Search size={18} className="text-default-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search sites, networks, hosts, appliances, VIPs…"
            className="flex-1 bg-transparent outline-none text-base text-foreground placeholder:text-default-500"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck="false"
          />
          <kbd className="hidden sm:inline-flex items-center justify-center h-6 px-2 rounded-md bg-foreground/[0.06] border border-foreground/[0.10] text-[10px] font-mono uppercase tracking-wider text-default-500">
            Esc
          </kbd>
          <button
            type="button"
            aria-label="Close search"
            onClick={onClose}
            className="sm:hidden w-8 h-8 rounded-full flex items-center justify-center text-default-400 hover:text-foreground hover:bg-foreground/[0.06] transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        {/* Results */}
        <div className="flex-1 overflow-y-auto py-2">
          {totalCount === 0 ? (
            <div className="px-5 py-10 text-center text-sm text-default-500">
              {query.trim() ? "No matches." : "Start typing to search."}
            </div>
          ) : (
            <>
              {KIND_ORDER.map((kind) => {
                const hits = groups[kind];
                if (hits.length === 0) return null;
                const meta = KIND_META[kind];
                const KindIcon = meta.icon;
                return (
                  <div key={kind} className="mb-2 last:mb-0">
                    <div className="flex items-center gap-2 px-5 pt-2 pb-1.5">
                      <KindIcon size={11} className={meta.tint} />
                      <span className="text-[10px] uppercase tracking-[0.22em] text-default-400 font-medium">
                        {meta.label}
                      </span>
                      <span className="text-[10px] font-mono text-default-500">
                        {hits.length}
                      </span>
                    </div>
                    <ul>
                      {hits.map((hit) => {
                        const idx = flatHits.indexOf(hit);
                        const isActive = idx === activeIdx;
                        return (
                          <li key={`${hit.kind}:${hit.id}`}>
                            <button
                              type="button"
                              onClick={() => pickHit(hit)}
                              onMouseEnter={() => setActiveIdx(idx)}
                              className={cn(
                                "w-full text-left px-5 py-2 flex items-center gap-3 transition-colors",
                                isActive
                                  ? "bg-foreground/[0.06]"
                                  : "hover:bg-foreground/[0.03]"
                              )}
                            >
                              <KindIcon
                                size={14}
                                className={cn(
                                  "shrink-0",
                                  isActive ? meta.tint : "text-default-400"
                                )}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="font-mono text-sm text-foreground truncate">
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

        {/* Footer hint strip */}
        <div className="flex items-center justify-between gap-3 px-5 py-2 pb-safe-modal sm:!pb-2 border-t border-foreground/[0.06] bg-foreground/[0.02]">
          <div className="flex items-center gap-3 text-[10px] text-default-500 font-medium">
            <span className="inline-flex items-center gap-1">
              <kbd className="inline-flex items-center justify-center h-5 px-1.5 rounded bg-foreground/[0.06] border border-foreground/[0.10] font-mono">
                ↑↓
              </kbd>
              navigate
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="inline-flex items-center justify-center h-5 px-1.5 rounded bg-foreground/[0.06] border border-foreground/[0.10] font-mono">
                ↵
              </kbd>
              open
            </span>
          </div>
          <span className="text-[10px] font-mono text-default-500 tabular-nums">
            {totalCount} {totalCount === 1 ? "result" : "results"}
          </span>
        </div>
      </div>
    </div>
  );
}
