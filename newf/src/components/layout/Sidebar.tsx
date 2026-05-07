import { useState } from "react";
import { NavLink } from "react-router-dom";
import { Avatar } from "@heroui/react";
import {
  MapPin,
  Network,
  Server,
  Wifi,
  Tag,
  Settings,
} from "lucide-react";

import { cn, getInitials } from "@/lib/utils";
import { useAuth } from "@/auth/AuthContext";
import { useTheme } from "@/theme/ThemeContext";
import { SettingsModal } from "./SettingsModal";

const NAV_ITEMS = [
  { path: "/sites", label: "Sites", icon: MapPin },
  { path: "/networks", label: "Networks", icon: Network },
  { path: "/hosts", label: "Hosts", icon: Server },
  { path: "/wifis", label: "Wi-Fi", icon: Wifi },
  { path: "/labels", label: "Labels", icon: Tag },
];

export function Sidebar() {
  const { user } = useAuth();
  const { isDark, setTheme } = useTheme();
  const [settingsOpen, setSettingsOpen] = useState(false);

  const initials = getInitials(user?.full_name ?? user?.username, "??");

  return (
    <>
      <aside className="hidden md:flex shrink-0 w-[260px] flex-col bg-content1/40 backdrop-blur-2xl border-r border-foreground/[0.06] px-3 py-5 relative">
        {/* right edge gradient seam */}
        <div className="pointer-events-none absolute top-0 bottom-0 right-0 w-px bg-gradient-to-b from-transparent via-primary/25 to-transparent" />

        {/* Brand */}
        <div className="flex items-center gap-3 px-2 py-1 mb-9">
          <div className="relative">
            <div className="absolute inset-0 rounded-xl bg-gradient-primary blur-md opacity-60 animate-pulse-glow" />
            <div className="relative w-10 h-10 rounded-xl bg-gradient-primary-vivid flex items-center justify-center text-white font-bold text-sm shadow-lg shadow-primary/40 ring-inner-soft">
              IP
            </div>
          </div>
          <div className="leading-tight">
            <p className="text-base font-semibold tracking-tight">IPMaze</p>
            <p className="text-[9px] uppercase tracking-[0.22em] text-default-400 font-medium mt-0.5">
              v0.1 · alpha
            </p>
          </div>
        </div>

        <p className="text-[9px] uppercase tracking-[0.22em] text-default-400 font-medium px-3 mb-2">
          Inventory
        </p>

        <nav className="flex flex-col gap-0.5">
          {NAV_ITEMS.map(({ path, label, icon: Icon }) => (
            <NavLink
              key={path}
              to={path}
              className={({ isActive }) =>
                cn(
                  "group relative flex items-center gap-3 px-3 py-2 rounded-xl transition-all duration-200",
                  isActive
                    ? "bg-foreground/[0.06] text-foreground"
                    : "text-default-500 hover:bg-foreground/[0.03] hover:text-foreground"
                )
              }
            >
              {({ isActive }) => (
                <>
                  {isActive && (
                    <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-full bg-gradient-primary shadow-glow-sm" />
                  )}
                  <Icon size={17} strokeWidth={1.75} />
                  <span className="text-sm font-medium tracking-tight">{label}</span>
                </>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="flex-1" />

        {/* Settings button (opens modal) */}
        <div className="mb-3">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-xl text-default-500 hover:bg-foreground/[0.03] hover:text-foreground transition-colors"
          >
            <Settings size={17} strokeWidth={1.75} />
            <span className="text-sm font-medium tracking-tight">Settings</span>
          </button>
        </div>

        {/* User card — static info; account management lives in Settings */}
        <div className="flex items-center gap-3 p-2.5 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06]">
          <div className="relative">
            <div className="absolute inset-0 rounded-full bg-gradient-primary blur-md opacity-50" />
            <Avatar
              name={initials}
              size="sm"
              classNames={{
                base: "relative w-9 h-9 bg-gradient-primary-vivid",
                name: "text-white text-xs font-semibold",
              }}
            />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold truncate tracking-tight">
              {user?.full_name ?? user?.username ?? "—"}
            </p>
            <p className="text-[11px] text-default-500 truncate font-mono">
              @{user?.username ?? "anonymous"}
            </p>
          </div>
        </div>
      </aside>

      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        isDark={isDark}
        onThemeChange={(d) => setTheme(d ? "dark" : "light")}
      />
    </>
  );
}
