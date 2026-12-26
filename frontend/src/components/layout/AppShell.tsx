import { useEffect, useState } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { Menu, Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { DeletionBanner } from "./DeletionBanner";
import { OfflineBanner } from "./OfflineBanner";
import { Sidebar } from "./Sidebar";
import { AboutLine } from "@/components/common/AboutLine";
import { AuroraBackground } from "@/components/common/AuroraBackground";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import { GlobalSearchModal } from "@/components/common/GlobalSearchModal";
import { useTenant } from "@/auth/TenantContext";
import { useOfflinePrefetch } from "@/lib/offlinePrefetch";
import { cn } from "@/lib/utils";
import { PAGE_COLUMN, PAGE_TOP, PageLayoutProvider, usePageLayout } from "./PageLayoutContext";

export function AppShell() {
  return (
    <PageLayoutProvider>
      <AppShellInner />
    </PageLayoutProvider>
  );
}

function AppShellInner() {
  const { t } = useTranslation("layout");
  const { fullBleed } = usePageLayout();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const location = useLocation();
  const isHome = location.pathname === "/";
  const { activeTenantId } = useTenant();
  useOfflinePrefetch(activeTenantId);

  // Close the mobile drawer on route change
  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname]);

  // Global "/" shortcut to open the search palette. We skip it when
  // the user is typing into an input/textarea/contenteditable so the
  // slash key keeps its normal meaning while editing a field. Also
  // support Cmd+K / Ctrl+K for the muscle memory of command-palette
  // users.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isTyping =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        target?.isContentEditable === true;

      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setSearchOpen((open) => !open);
        return;
      }
      // A modal owns the keyboard: "/" must not stack the palette on it.
      if (e.key === "/" && !isTyping && !target?.closest('[role="dialog"], [role="alertdialog"]')) {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  return (
    <div className="relative min-h-dvh flex">
      <AuroraBackground />
      <Sidebar
        isMobileOpen={mobileNavOpen}
        onMobileClose={() => setMobileNavOpen(false)}
        onSearchOpen={() => setSearchOpen(true)}
      />
      {/* Full-bleed: from md up the column is exactly the viewport, so the
          page's panes scroll on their own; phones keep the window scroll. */}
      <main className={cn("flex-1 min-w-0 overflow-x-hidden", fullBleed && "flex flex-col min-h-dvh md:h-dvh", isHome && "flex flex-col")}>
        {/* Mobile top bar — only below md */}
        <header className="md:hidden sticky top-0 z-30 flex shrink-0 items-center gap-3 h-14 px-3 bg-background/80 backdrop-blur-xl border-b border-foreground/[0.06] pt-[var(--safe-top)] [&]:h-[calc(3.5rem+var(--safe-top))]">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            aria-label={t("shell.openMenu")}
            className="w-10 h-10 rounded-xl flex items-center justify-center text-default-500 hover:text-foreground hover:bg-foreground/[0.06] transition-colors"
          >
            <Menu size={20} />
          </button>
          <Link to="/" aria-label={t("shell.home")} className="flex items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            <img
              src="/logo.svg"
              alt={t("shell.logoAlt")}
              className="w-8 h-8 rounded-lg object-cover ring-1 ring-foreground/10"
            />
            <p className="text-sm font-semibold tracking-tight">IPMaze</p>
          </Link>
          {/* The palette, the same one the drawer's search trigger opens. */}
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            aria-label={t("shell.openSearch")}
            className="ml-auto w-10 h-10 rounded-xl flex items-center justify-center text-default-500 hover:text-foreground hover:bg-foreground/[0.06] transition-colors"
          >
            <Search size={19} />
          </button>
        </header>
        <OfflineBanner />
        <DeletionBanner />

        <div
          className={
            fullBleed
              ? "flex-1 min-h-0 flex flex-col"
              : cn(PAGE_COLUMN, PAGE_TOP, "pb-6 sm:pb-8 md:pb-10", isHome && "flex-1")
          }
        >
          <ErrorBoundary page resetKey={location.key}>
            <Outlet />
          </ErrorBoundary>
        </div>
        {/* At the foot of the screen, or after a page that is longer. */}
        {isHome && (
          <footer className="px-4 pb-safe-bottom">
            <AboutLine />
          </footer>
        )}
      </main>

      <GlobalSearchModal
        isOpen={searchOpen}
        onClose={() => setSearchOpen(false)}
      />
    </div>
  );
}
