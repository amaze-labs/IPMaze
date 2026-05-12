import { useEffect, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { Menu } from "lucide-react";

import { Sidebar } from "./Sidebar";
import { AuroraBackground } from "@/components/common/AuroraBackground";
import { GlobalSearchModal } from "@/components/common/GlobalSearchModal";

export function AppShell() {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const location = useLocation();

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
      if (e.key === "/" && !isTyping) {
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
      <main className="flex-1 min-w-0 overflow-x-hidden">
        {/* Mobile top bar — only below md */}
        <header className="md:hidden sticky top-0 z-30 flex items-center gap-3 h-14 px-3 bg-background/80 backdrop-blur-xl border-b border-foreground/[0.06] pt-[env(safe-area-inset-top)] [&]:h-[calc(3.5rem+env(safe-area-inset-top))]">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Open menu"
            className="w-10 h-10 rounded-xl flex items-center justify-center text-default-500 hover:text-foreground hover:bg-foreground/[0.06] transition-colors"
          >
            <Menu size={20} />
          </button>
          <div className="flex items-center gap-2.5">
            <div className="relative">
              <div className="absolute inset-0 rounded-lg bg-gradient-primary blur-md opacity-60" />
              <div className="relative w-8 h-8 rounded-lg bg-gradient-primary-vivid flex items-center justify-center text-white font-bold text-[11px] shadow-md shadow-primary/30 ring-inner-soft">
                IP
              </div>
            </div>
            <p className="text-sm font-semibold tracking-tight">IPMaze</p>
          </div>
        </header>

        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 md:px-10 py-6 sm:py-8 md:py-10">
          <Outlet />
        </div>
      </main>

      <GlobalSearchModal
        isOpen={searchOpen}
        onClose={() => setSearchOpen(false)}
      />
    </div>
  );
}
