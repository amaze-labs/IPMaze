import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, type To } from "react-router-dom";
import { ChevronRight, Folder, MapPinOff, Server } from "lucide-react";

import { splitListPane } from "@/components/common/SplitList";
import { SiteBand } from "@/components/common/SiteBand";
import { ROLE_META } from "@/lib/hostRoles";
import { ALL_PICK } from "@/lib/hostSplit";
import type { TreeNode } from "@/lib/hostTree";
import { cn } from "@/lib/utils";
import { ClusterRefChip } from "../parts/HostBits";

export interface HostSplitNavProps {
  /** `buildHostTree` over the rows the pills keep. */
  tree: TreeNode[];
  /** Hosts the pills keep, every site. */
  total: number;
  /** The pick's key, `null` when nothing is picked (All hosts on desktop). */
  selectedKey: string | null;
  /** Where a pick lives: its key and the site it sits in. */
  pickTo: (key: string, siteId: string | null) => To;
}

function Item({
  to,
  on,
  depth = 0,
  count,
  children,
}: {
  to: To;
  on: boolean;
  depth?: 0 | 1 | 2;
  count: number;
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      aria-current={on ? "page" : undefined}
      className={cn(
        "flex min-h-9 items-center gap-2 border-l-2 py-1.5 pr-4 text-[13px] transition-colors focus-visible:bg-foreground/[0.04] focus-visible:outline-none",
        depth === 0 ? "pl-4" : depth === 1 ? "pl-11" : "pl-14",
        on ? "border-primary bg-primary/[0.09] text-foreground" : "border-transparent text-default-600 hover:bg-foreground/[0.02]"
      )}
    >
      {children}
      <span className="ml-auto shrink-0 pl-2 font-mono text-xs tabular-nums text-default-400">{count}</span>
    </Link>
  );
}

/**
 * The Split view's list pane (#260): All hosts, every site with what it
 * holds — its clusters, its Standalone hosts by role — and Unplaced last.
 * The groups are the Tree's own (`buildHostTree`), counts included. A site
 * opens with its chevron; the one holding the pick is open.
 */
export function HostSplitNav({ tree, total, selectedKey, pickTo }: HostSplitNavProps) {
  const { t } = useTranslation("hosts");
  // What the user toggled; a site with no entry is open only while it
  // holds the pick.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});

  return (
    <section aria-label={t("split.nav.aria")} className={splitListPane}>
      <nav className="min-h-0 flex-1 overflow-y-auto py-2">
        <Item to={pickTo(ALL_PICK, null)} on={selectedKey === null || selectedKey === ALL_PICK} count={total}>
          <Server size={14} className="text-default-400" aria-hidden />
          {t("tree.allHosts")}
        </Item>
        {tree.map((site) => {
          if (site.type !== "site") return null;
          if (site.siteId === null)
            return (
              <div key={site.key} className="mt-1.5">
                <Item to={pickTo(site.key, null)} on={selectedKey === site.key} count={site.hosts}>
                  <MapPinOff size={14} className="text-default-400" aria-hidden />
                  <span className="text-default-500">{site.name}</span>
                </Item>
              </div>
            );
          const holdsPick =
            selectedKey !== null && (selectedKey === site.key || site.children.some((c) => c.key === selectedKey || c.children.some((r) => r.key === selectedKey)));
          const open = toggled[site.key] ?? holdsPick;
          return (
            <div key={site.key} className="relative mt-1.5">
              <SiteBand color={site.color} />
              <div
                className={cn(
                  "flex items-center border-l-2 transition-colors",
                  selectedKey === site.key ? "border-primary bg-primary/[0.09]" : "border-transparent hover:bg-foreground/[0.02]"
                )}
              >
                <button
                  type="button"
                  aria-expanded={open}
                  aria-label={open ? t("split.nav.closeSite", { site: site.name }) : t("split.nav.openSite", { site: site.name })}
                  onClick={() => setToggled((prev) => ({ ...prev, [site.key]: !open }))}
                  className="flex h-9 w-9 shrink-0 items-center justify-center pl-2 text-default-400 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
                >
                  <ChevronRight size={14} className={cn("transition-transform", open && "rotate-90")} aria-hidden />
                </button>
                <Link
                  to={pickTo(site.key, site.siteId)}
                  aria-current={selectedKey === site.key ? "page" : undefined}
                  className="flex min-h-9 min-w-0 flex-1 items-center gap-2 py-1.5 pr-4 text-sm font-semibold focus-visible:outline-none focus-visible:underline"
                >
                  <span className="truncate">{site.name}</span>
                  <span className="ml-auto shrink-0 pl-2 font-mono text-xs font-normal tabular-nums text-default-400">{site.hosts}</span>
                </Link>
              </div>
              {open &&
                site.children.map((c) => {
                  if (c.type !== "cluster") return null;
                  const roles = c.children.filter((r): r is Extract<TreeNode, { type: "role" }> => r.type === "role");
                  return (
                    <div key={c.key}>
                      <Item to={pickTo(c.key, site.siteId)} on={selectedKey === c.key} depth={1} count={c.hosts}>
                        {c.clusterId ? (
                          <ClusterRefChip cluster={{ id: c.clusterId, name: c.name }} />
                        ) : (
                          <>
                            <Folder size={14} className="text-default-400" aria-hidden />
                            {c.name}
                          </>
                        )}
                      </Item>
                      {roles.map((r) => {
                        const Icon = r.role ? ROLE_META[r.role].icon : null;
                        return (
                          <Item key={r.key} to={pickTo(r.key, site.siteId)} on={selectedKey === r.key} depth={2} count={r.hosts}>
                            {Icon ? (
                              <Icon size={14} className="text-default-400" aria-hidden />
                            ) : (
                              <span className="w-3.5" aria-hidden />
                            )}
                            <span className={r.role ? undefined : "text-default-400"}>{r.name}</span>
                          </Item>
                        );
                      })}
                    </div>
                  );
                })}
            </div>
          );
        })}
      </nav>
    </section>
  );
}
