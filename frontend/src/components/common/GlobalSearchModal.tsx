import { isCloudKind } from "@/lib/cloud";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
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
import type { TFunction } from "i18next";
import { Trans, useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { placeText } from "@/lib/choices";
import type { ApplianceKind, InLineKind, Page, SearchHit as Found } from "@/api/schemas";
import { KIND_ICON as APPLIANCE_ICON, KIND_LABEL as APPLIANCE_LABEL } from "@/components/appliances/parts";
import { eyebrow } from "@/components/common/Section";
import { useGlobalSearch } from "@/components/common/useGlobalSearch";
import { usePages } from "@/components/pages/usePages";
import { Modal } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";
import { first } from "@/lib/search";
import { askedFor, CONTAINS, rankOf } from "@/lib/textMatch";
import { uplinkKind } from "@/lib/uplinks";
import { IN_LINE_ICON, inLineKind } from "@/components/inLine/parts";
import { lineWith } from "@/lib/pageText";
import { siteLabel } from "@/lib/siteEmoji";

/**
 * Global search palette — opened by pressing `/` anywhere in the app
 * or by clicking the search-trigger in the sidebar.
 *
 * Searches every resource type and groups results by category so the
 * distinction stays clear. Every result opens its own page (a split
 * view selects it). What is found, and in which order, comes from
 * `useGlobalSearch` (#752): the lists the browser holds or, for a large
 * workspace, the API. Here the rows are only worded. The documentation
 * pages are always searched here.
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

type Kind = Found["kind"] | "page";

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

type T = TFunction<["layout", "common"]>;

/** Why this row is here, or what tells it from the others. */
function secondLine(hit: Found, t: T): ReactNode {
  const { address: ip } = hit;
  const address = ip && <Mono>{ip}</Mono>;
  if (hit.found === "machine") {
    return <Trans t={t} i18nKey="search.publicOf" values={{ ip, site: hit.site }} components={MONO} />;
  }
  switch (hit.kind) {
    case "site": {
      if (hit.found === "network") {
        const subnet = hit.subnets?.map((s) => (s.cloud_network ? `${s.subnet} (${s.cloud_network})` : s.subnet)).join(", ");
        return <Trans t={t} i18nKey="search.ownsIn" values={{ ip, subnet }} components={MONO} />;
      }
      if (!hit.found) return address ?? hit.description;
      return (
        <Trans
          t={t}
          i18nKey={hit.line ? "search.publicLine" : hit.found === "free" ? "search.publicFree" : "search.publicSeen"}
          values={{ ip, line: hit.line ? (hit.line.carrier ?? uplinkKind(hit.line)) : "" }}
          components={MONO}
        />
      );
    }
    case "network": {
      const { vlan, gateway } = hit;
      const parts = [
        hit.place && placeText(hit.place),
        hit.found ? (
          <Trans t={t} i18nKey={vlan != null ? "search.holdsVlan" : "search.holds"} values={{ ip, vlan }} components={MONO} />
        ) : (
          vlan != null && t("search.vlan", { vlan })
        ),
        gateway && <Trans t={t} i18nKey="search.gateway" values={{ gateway }} components={MONO} />,
      ].filter(Boolean);
      return parts.length > 0 && parts.map((part, i) => <Fragment key={i}>{i > 0 && " · "}{part}</Fragment>);
    }
    case "host":
      if (hit.mac) {
        return (
          <>
            <Mono>{hit.mac}</Mono> · {hit.interface}
          </>
        );
      }
      return address ?? hit.description ?? t(`search.hostKinds.${hit.type as "physical" | "virtual"}`);
    case "appliance": {
      const kind = hit.type as ApplianceKind;
      return (
        <>
          {APPLIANCE_LABEL[kind]} · {address ?? hit.model ?? (isCloudKind(kind) ? "" : t("search.noManagementIp"))}
        </>
      );
    }
    case "wifi":
      return [hit.security, hit.band].filter(Boolean).join(" · ") || hit.description;
    case "in-line-device":
      return [inLineKind(hit.type as InLineKind), hit.model ?? hit.site].filter(Boolean).join(" · ");
    default:
      return address ?? hit.description;
  }
}

function toRow(hit: Found, t: T): SearchHit {
  const to = `/${hit.kind}s/${hit.id}`;
  return {
    kind: hit.kind,
    id: hit.id,
    primary: hit.kind === "site" ? siteLabel({ name: hit.name, icon_emoji: hit.emoji }) : hit.name,
    mono: hit.kind !== "site" && hit.kind !== "label",
    secondary: secondLine(hit, t),
    icon:
      hit.kind === "appliance"
        ? APPLIANCE_ICON[hit.type as ApplianceKind]
        : hit.kind === "in-line-device"
          ? IN_LINE_ICON[hit.type as InLineKind]
          : undefined,
    // found by an address: the network page points at it (#206)
    to: hit.kind === "network" && hit.found ? `${to}?ip=${encodeURIComponent(hit.address!)}` : to,
  };
}

export function GlobalSearchModal({ isOpen, onClose }: GlobalSearchModalProps) {
  const { t } = useTranslation(["layout", "common"]);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const order = useMemo(() => groupOrder(pathname), [pathname]);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const { answer, searching, failed } = useGlobalSearch(query, isOpen);
  const pagesQuery = usePages(isOpen);

  // The old text goes as the palette closes, not as it opens again: the API
  // would be asked for it first.
  useEffect(() => {
    if (!isOpen) {
      setQuery("");
      setActiveIdx(0);
      return;
    }
    // Autofocus after the modal animation has placed the input.
    const t = setTimeout(() => inputRef.current?.focus(), 50);
    return () => clearTimeout(t);
  }, [isOpen]);

  // ---- build hits ---------------------------------------------------
  const groups: Record<Kind, SearchHit[]> = useMemo(() => {
    const out = Object.fromEntries(KIND_ORDER.map((k) => [k, []])) as unknown as Record<Kind, SearchHit[]>;
    for (const hit of answer.hits) out[hit.kind].push(toRow(hit, t));
    if (!isOpen) return out;

    // By title, or by a line of the text: that line says why it is here (#639).
    const asked = askedFor(query);
    const lines = new Map<string, string | null>();
    const rank = (p: Page) => {
      const byTitle = rankOf(asked, [p.title]);
      const line = asked.text ? lineWith(p, asked.text) : null;
      lines.set(p.id, line);
      return byTitle ?? (line ? CONTAINS : null);
    };
    out.page = first(pagesQuery.data ?? [], (p) => p.title, rank).map((p) => ({
      kind: "page",
      id: p.id,
      primary: p.title,
      mono: false,
      secondary: lines.get(p.id) ?? undefined,
      to: `/pages/${p.id}`,
    }));
    return out;
  }, [answer, query, isOpen, pagesQuery.data, t]);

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
      // Not one of an older text's rows: what was typed is still being searched.
      const hit = searching ? undefined : flatHits[activeIdx];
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
          maxLength={200} // the API's own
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
        {failed && (
          <div role="alert" className="px-5 py-3 text-center text-sm text-danger">
            {t("search.failed")}
          </div>
        )}
        {totalCount === 0 ? (
          !failed && (
            <div className="px-5 py-10 text-center text-sm text-default-500">
              {searching ? t("search.searching") : query.trim() ? t("search.noMatches") : t("search.startTyping")}
            </div>
          )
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
