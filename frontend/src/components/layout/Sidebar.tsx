import { useEffect, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  BarChart3,
  BookOpen,
  Boxes,
  CreditCard,
  ExternalLink,
  Globe,
  Home,
  LayoutDashboard,
  LifeBuoy,
  Link as LinkIcon,
  MapPin,
  Network,
  NotebookText,
  Router,
  Server,
  Settings,
  Share2,
  Shield,
  Tag,
  Terminal,
  Waypoints,
  Wifi,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import { SITE_PARAM } from "@/lib/useSiteScope";
import { ProjectLinks } from "@/components/common/AboutLine";
import { UserAvatar } from "@/components/common/UserAvatar";
import { eyebrow } from "@/components/common/Section";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";
import { useAuth } from "@/auth/AuthContext";
import { useSiteAccess } from "@/auth/siteAccess";
import { getAppVersion } from "@/api/endpoints/auth";
import { getNavLinks } from "@/api/endpoints/ui";
import { listSites } from "@/api/endpoints/sites";
import { listNetworks } from "@/api/endpoints/networks";
import { listHosts } from "@/api/endpoints/hosts";
import { listAppliances } from "@/api/endpoints/appliances";
import { listVips } from "@/api/endpoints/vips";
import { listClusters } from "@/api/endpoints/clusters";
import { listWifis } from "@/api/endpoints/wifis";
import { listLabels } from "@/api/endpoints/labels";
import { locale } from "@/i18n";
import { isMeshNetwork } from "@/lib/networks";
import { SearchTrigger } from "@/components/common/SearchTrigger";
import { SettingsModal } from "./SettingsModal";
import { TenantSwitcher } from "./TenantSwitcher";
import { CreateWorkspaceModal } from "./CreateWorkspaceModal";

/**
 * `siteScope` marks the entries whose page can be narrowed to one site,
 * so the link carries the site the user is currently working in:
 *
 *   - "mirror"  — the page keeps `?site=` in step with its filter bar
 *                 (`useSiteScopedFilters`), so landing there with no
 *                 param means the user cleared the site: the sidebar
 *                 drops the scope with it.
 *   - "handoff" — the page reads the param once and strips it (the
 *                 topology owns its scope in its own prefs), so its
 *                 pathname says nothing about the current scope and the
 *                 rule above must NOT apply.
 *
 * Sites and Labels have no site scope: Labels are not site-bound, and
 * the site list is where you go to pick a different one.
 */
type NavEntity = "sites" | "networks" | "hosts" | "appliances" | "vips" | "clusters" | "wifi" | "labels" | "infrastructure";

const NAV_ITEMS: {
  path: string;
  entity: NavEntity;
  icon: LucideIcon;
  siteScope?: "mirror" | "handoff";
}[] = [
  { path: "/sites", entity: "sites", icon: MapPin },
  { path: "/networks", entity: "networks", icon: Network, siteScope: "mirror" },
  { path: "/hosts", entity: "hosts", icon: Server, siteScope: "mirror" },
  {
    path: "/appliances",
    entity: "appliances",
    icon: Router,
    siteScope: "mirror",
  },
  { path: "/vips", entity: "vips", icon: Waypoints, siteScope: "mirror" },
  { path: "/clusters", entity: "clusters", icon: Boxes, siteScope: "mirror" },
  { path: "/wifis", entity: "wifi", icon: Wifi, siteScope: "mirror" },
  { path: "/labels", entity: "labels", icon: Tag },
  {
    path: "/infrastructure",
    entity: "infrastructure",
    icon: Share2,
    siteScope: "handoff",
  },
];

/**
 * How many of each collection the workspace holds (#385), for the count
 * beside each Inventory entry. Read off the lists the pages and the search
 * already query, under the same keys, so the sidebar adds no endpoint, every
 * write that invalidates a list updates its count, and the offline copy
 * (filled by `lib/offlinePrefetch.ts`) answers it too. Whole workspace,
 * never narrowed by the `?site=` scope the links carry. An entry with no
 * data yet (loading, failed) has no count, so a `0` never flashes before
 * the real number; Infrastructure is a view, not a collection.
 */
function useNavCounts(): Partial<Record<NavEntity, number>> {
  const sites = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const networks = useQuery({ queryKey: ["networks"], queryFn: listNetworks });
  const hosts = useQuery({ queryKey: ["hosts"], queryFn: listHosts });
  const appliances = useQuery({ queryKey: ["appliances"], queryFn: listAppliances });
  const vips = useQuery({ queryKey: ["vips"], queryFn: listVips });
  const clusters = useQuery({ queryKey: ["clusters"], queryFn: listClusters });
  const wifis = useQuery({ queryKey: ["wifis"], queryFn: listWifis });
  const labels = useQuery({ queryKey: ["labels"], queryFn: listLabels });
  return {
    sites: sites.data?.length,
    // A mesh VPN's range (#343) is not a site network: the Home's counter
    // leaves it out, and so does this one.
    networks: networks.data?.filter((n) => !isMeshNetwork(n)).length,
    hosts: hosts.data?.length,
    appliances: appliances.data?.length,
    vips: vips.data?.length,
    clusters: clusters.data?.length,
    wifi: wifis.data?.length,
    labels: labels.data?.length,
  };
}

/** Pages that mirror `?site=` — see `siteScope` above. */
const MIRROR_PATHS = new Set(
  NAV_ITEMS.filter((i) => i.siteScope === "mirror").map((i) => i.path)
);

// Icons an operator can name in `UI_NAV_LINKS` (`Label|href|icon`).
// Anything else falls back to a generic link icon — see below.
const LINK_ICONS: Record<string, LucideIcon> = {
  activity: Activity,
  "bar-chart-3": BarChart3,
  "book-open": BookOpen,
  "credit-card": CreditCard,
  "external-link": ExternalLink,
  globe: Globe,
  home: Home,
  "layout-dashboard": LayoutDashboard,
  "life-buoy": LifeBuoy,
  link: LinkIcon,
  shield: Shield,
  terminal: Terminal,
};

const navRowClass = ({ isActive }: { isActive: boolean }) =>
  cn(
    "group relative flex items-center gap-3 px-3 py-2 rounded-xl transition-all duration-200",
    isActive
      ? "bg-foreground/[0.06] text-foreground"
      : "text-default-500 hover:bg-foreground/[0.03] hover:text-foreground",
  );

function NavRowContent({
  isActive,
  icon: Icon,
  label,
  count,
}: {
  isActive: boolean;
  icon: LucideIcon;
  label: string;
  /** How many the workspace holds; omitted = no count drawn. */
  count?: number;
}) {
  return (
    <>
      {isActive && (
        <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-full bg-primary" />
      )}
      <Icon
        size={17}
        strokeWidth={1.75}
        // The leaf icon picks up the accent on the active row, so the
        // nav re-skins with the rest of the UI when the user picks a
        // different accent in Settings. Inactive rows stay grey for
        // contrast.
        className={isActive ? "text-primary-400" : undefined}
      />
      <span className="text-sm font-medium tracking-tight">{label}</span>
      {count !== undefined && (
        <span
          className={cn(
            "ml-auto font-mono text-[11px] tabular-nums",
            isActive ? "text-default-500" : "text-default-400",
          )}
        >
          {count.toLocaleString(locale())}
        </span>
      )}
    </>
  );
}

interface SidebarProps {
  /** Whether the mobile drawer is open. Desktop sidebar is always visible. */
  isMobileOpen?: boolean;
  onMobileClose?: () => void;
  /** Opens the global search palette. Owned by AppShell. */
  onSearchOpen?: () => void;
}

export function Sidebar({
  isMobileOpen = false,
  onMobileClose,
  onSearchOpen,
}: SidebarProps) {
  const { t } = useTranslation(["layout", "common"]);
  const { limited } = useSiteAccess();
  const navigate = useNavigate();
  const { user } = useAuth();
  const location = useLocation();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [createWorkspaceOpen, setCreateWorkspaceOpen] = useState(false);
  // The workspace whose settings are open (null = closed).

  // The site the user is working in, carried into the entries that can be
  // narrowed by it. Read from the URL, never stored: opening a site sets
  // it, a `?site=` on any page keeps it, and clearing the site filter on
  // a page that mirrors the param drops it. Anything else — Labels, the
  // site list, a details page — leaves it alone, so a detour does not
  // lose the context.
  const [siteScope, setSiteScope] = useState<string | null>(null);
  useEffect(() => {
    const onSite = location.pathname.match(/^\/sites\/([^/]+)/);
    if (onSite) {
      setSiteScope(onSite[1]);
      return;
    }
    const param = new URLSearchParams(location.search).get(SITE_PARAM);
    if (param) {
      setSiteScope(param);
      return;
    }
    if (MIRROR_PATHS.has(location.pathname)) setSiteScope(null);
  }, [location.pathname, location.search]);

  // App version baked in at Docker build time (via the APP_VERSION
  // env). `null` in dev → the version line under the brand simply
  // doesn't render, no layout shift.
  const versionQuery = useQuery({
    queryKey: ["app-version"],
    queryFn: getAppVersion,
    // The version is baked at image build time (`APP_VERSION` env →
    // /api/version). It can't change during a session; mark the
    // query as never stale and never GC'd so we don't waste any
    // refetches or memory reclaims on a value that's immutable until
    // the page is reloaded.
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
  const appVersion = versionQuery.data?.version ?? null;

  // Operator-configured links (`UI_NAV_LINKS`). Static for the process
  // lifetime, same caching rationale as the version. Empty → the block
  // above Settings simply doesn't render.
  const navLinksQuery = useQuery({
    queryKey: ["ui-links"],
    queryFn: getNavLinks,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
  const navLinks = navLinksQuery.data ?? [];

  const counts = useNavCounts();

  // Lock page scroll while the mobile drawer is open. The hook is
  // reference-counted, so nested holders (drawer + modal opened from
  // inside it) all play nice.
  useBodyScrollLock(isMobileOpen);

  const handleNavClick = () => {
    if (isMobileOpen) onMobileClose?.();
  };

  // Inner sidebar content reused by both desktop aside and mobile drawer.
  // The mobile drawer's dismiss UX is fully delegated to the backdrop
  // (tap anywhere outside the panel — see the <button> backdrop below
  // in the JSX) and to the NavLink click handler (`handleNavClick`).
  // The explicit X close button was redundant with both and stole real
  // estate from the brand row on small viewports.
  const content = (
    <>
      {/* Brand — also links to the Home (#239), like the Dashboard row —
          and the project's links. A long version (a preview's) is cut. */}
      <div className="flex items-center gap-1 mb-9">
        <Link
          to="/"
          onClick={handleNavClick}
          aria-label={t("shell.home")}
          className="flex flex-1 min-w-0 items-center gap-3 px-2 py-1 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <img
            src="/logo.svg"
            alt={t("shell.logoAlt")}
            className="w-10 h-10 shrink-0 rounded-xl object-cover ring-1 ring-foreground/10"
          />
          <div className="min-w-0 leading-tight">
            <p className="text-xl font-semibold tracking-tight">IPMaze</p>
            {appVersion && (
              <p className={cn(eyebrow, "mt-0.5 truncate")} title={appVersion}>
                {appVersion}
              </p>
            )}
          </div>
        </Link>
        <ProjectLinks />
      </div>

      {/* Workspace switcher — Personal + every tenant the user belongs to.
          Selecting re-scopes every API call (X-Tenant-ID) and refetches
          all pages. "Create tenant" is wired to its modal in a later
          commit. */}
      <div className="mb-3">
        <TenantSwitcher
          onSelect={handleNavClick}
          onCreate={() => {
            setCreateWorkspaceOpen(true);
            handleNavClick();
          }}
          // A page (#510): no sidebar item matches it, so none is selected.
          onManage={(id) => navigate(`/workspaces/${id}`)}
        />
      </div>

      {/* Global search trigger — clicking opens the search palette;
          pressing `/` anywhere has the same effect (handled by
          AppShell). The trigger doubles as a visual reminder of the
          keyboard shortcut. */}
      {onSearchOpen && (
        <SearchTrigger
          onClick={() => {
            onSearchOpen();
            // On mobile the drawer is open behind the palette — close
            // it so the user sees the palette properly.
            if (isMobileOpen) onMobileClose?.();
          }}
        />
      )}

      {/* The Home (#239). `end`, or every route would light it up. */}
      <nav className="flex flex-col gap-0.5 mt-3 mb-6">
        <NavLink to="/" end onClick={handleNavClick} className={navRowClass}>
          {({ isActive }) => (
            <NavRowContent
              isActive={isActive}
              icon={LayoutDashboard}
              label={t("sidebar.dashboard")}
            />
          )}
        </NavLink>
        {/* A page belongs to no site: an access kept to some reads none (#742). */}
        {!limited && (
          <NavLink to="/pages" onClick={handleNavClick} className={navRowClass}>
            {({ isActive }) => (
              <NavRowContent
                isActive={isActive}
                icon={NotebookText}
                label={t("common:entities.documentation")}
              />
            )}
          </NavLink>
        )}
      </nav>

      <p className={cn(eyebrow, "px-3 mb-2")}>
        {t("sidebar.inventory")}
      </p>

      <nav className="flex flex-col gap-0.5">
        {NAV_ITEMS.map(({ path, entity, icon: Icon, siteScope: scoped }) => (
          <NavLink
            key={path}
            to={
              scoped && siteScope
                ? { pathname: path, search: `?${SITE_PARAM}=${siteScope}` }
                : path
            }
            onClick={handleNavClick}
            className={navRowClass}>
            {({ isActive }) => (
              <NavRowContent
                isActive={isActive}
                icon={Icon}
                label={t(`common:entities.${entity}`)}
                count={counts[entity]}
              />
            )}
          </NavLink>
        ))}
      </nav>

      <div className="flex-1" />

      {/* Operator links — plain anchors, not router links: they point
          outside the SPA (another app on this origin, or an external
          URL, which opens in a new tab). Paths served by something in
          front of IPMaze must also be in the service worker's
          navigateFallbackDenylist, or the SW would answer with the SPA. */}
      {navLinks.length > 0 && (
        <nav className="flex flex-col gap-0.5 mb-1">
          {navLinks.map((link) => {
            const external = /^https?:\/\//i.test(link.href);
            const Icon =
              (link.icon && LINK_ICONS[link.icon]) ||
              (external ? ExternalLink : LinkIcon);
            return (
              <a
                key={`${link.label}|${link.href}`}
                href={link.href}
                target={external ? "_blank" : undefined}
                rel={external ? "noopener noreferrer" : undefined}
                onClick={handleNavClick}
                className="flex items-center gap-3 px-3 py-2 rounded-xl text-default-500 hover:bg-foreground/[0.03] hover:text-foreground transition-colors">
                <Icon size={17} strokeWidth={1.75} />
                <span className="text-sm font-medium tracking-tight">
                  {link.label}
                </span>
              </a>
            );
          })}
        </nav>
      )}

      {/* User card — the one account control in the footer: it opens
          Settings. The standalone gear row that used to sit above it is
          gone; both pointed at the same dialog and cost a row of height.
          Text lives in <span>s, not <p>s: this is a <button> now, and a
          <p> inside one is invalid. */}
      <button
        type="button"
        onClick={() => {
          setSettingsOpen(true);
          handleNavClick();
        }}
        aria-label={t("sidebar.openSettings", { user: user?.username ?? t("sidebar.anonymous") })}
        className="group mt-2 w-full flex items-center gap-3 p-2.5 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06] text-left hover:bg-foreground/[0.05] hover:border-foreground/[0.10] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary/50">
        <UserAvatar
          avatarBase64={user?.avatar_base64}
          gravatarUrl={user?.gravatar_url}
          name={user?.full_name ?? user?.username}
        />
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-semibold truncate tracking-tight">
            {user?.full_name ?? user?.username ?? "—"}
          </span>
          <span className="block text-[11px] text-default-500 truncate font-mono">
            @{user?.username ?? t("sidebar.anonymous")}
          </span>
        </span>
        {/* Keeps the "this opens Settings" affordance the removed row
            used to carry. */}
        <Settings
          size={15}
          strokeWidth={1.75}
          className="shrink-0 text-default-400 group-hover:text-foreground transition-colors"
        />
      </button>
    </>
  );

  return (
    <>
      {/* Desktop sidebar — always visible from md up.
          Sticky + h-dvh + self-start keeps it pinned to the viewport while
          the main column scrolls; without this the Settings button and the
          user card slide off the screen on long pages. Both panels scroll
          when the screen is low, and `*:shrink-0` keeps their rows' height:
          a flex column squeezes its children before it overflows (#691). */}
      <aside className="hidden md:flex shrink-0 w-[260px] sticky top-0 self-start h-dvh max-h-dvh overflow-y-auto flex-col *:shrink-0 bg-content1/40 backdrop-blur-2xl border-r border-foreground/[0.06] px-3 py-5 relative z-10">
        {content}
      </aside>

      {/* Mobile drawer — backdrop + sliding panel */}
      <div
        className={cn(
          "md:hidden fixed inset-0 z-50 transition-opacity duration-200",
          isMobileOpen
            ? "opacity-100 pointer-events-auto"
            : "opacity-0 pointer-events-none"
        )}
        // Closed, it is out of the keyboard's way too, not only out of sight.
        inert={!isMobileOpen}
      >
        {/* Backdrop */}
        <button
          type="button"
          aria-label={t("shell.closeMenu")}
          onClick={onMobileClose}
          className="absolute inset-0 bg-background/70 backdrop-blur-md cursor-default"
        />
        {/* Panel */}
        <aside
          className={cn(
            "absolute top-0 left-0 h-dvh w-[280px] max-w-[85vw] flex flex-col overflow-y-auto overscroll-contain *:shrink-0 bg-content1/95 backdrop-blur-2xl border-r border-foreground/[0.08] px-3 pt-safe-top pb-safe-bottom transition-transform duration-200 ease-out",
            isMobileOpen ? "translate-x-0" : "-translate-x-full"
          )}
        >
          {content}
        </aside>
      </div>

      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />

      <CreateWorkspaceModal
        isOpen={createWorkspaceOpen}
        onClose={() => setCreateWorkspaceOpen(false)}
      />

    </>
  );
}
