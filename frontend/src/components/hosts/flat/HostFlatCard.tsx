import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";

import type { HostOverview } from "@/api/schemas";
import { HostAddresses } from "../parts/HostAddresses";
import { KindIcon, SyncGlyph } from "../parts/HostBits";
import type { FlatDensity } from "./HostFlatRow";

/**
 * A flat-table row on a phone (§3.4): hostname, kind, site and its addresses
 * (every one, or one and `+N` when compact). Rendered inside the row's own `<tr>`,
 * so the click / keyboard / panel behaviour is the desktop row's.
 */
export function HostFlatCard({
  row,
  siteName,
  open,
  tree,
  isNode,
  density,
  lead = null,
}: {
  row: HostOverview;
  /** Resolved name; undefined with a `site_id` = a site we cannot name. */
  siteName: string | undefined;
  open: boolean;
  tree: "mid" | "last" | null;
  isNode: boolean;
  density: FlatDensity;
  /** The network whose address leads (#524). */
  lead?: string | null;
}) {
  const { t } = useTranslation("hosts");
  const line = tree
    ? `pl-[46px] pr-4 relative before:absolute before:left-7 before:top-0 before:border-l before:border-default-300 ${
        tree === "last" ? "before:h-5" : "before:bottom-0"
      } after:absolute after:left-7 after:top-5 after:w-2.5 after:border-t after:border-default-300`
    : "px-4";
  return (
    <div className={`py-2.5 ${line}`}>
      <div className="flex items-center gap-2 min-w-0">
        <KindIcon kind={row.kind} size={15} />
        <span className={`font-mono text-[13px] text-foreground truncate ${isNode ? "font-semibold" : "font-medium"}`}>{row.hostname}</span>
        {row.external_source && <SyncGlyph source={row.external_source} />}
        <ChevronDown size={13} aria-hidden className={`shrink-0 text-default-400 opacity-50 transition-transform ${open ? "rotate-180" : ""}`} />
        <span className="ml-auto shrink-0 text-xs text-default-500">{t(`bits.kindWord.${row.kind}`)}</span>
      </div>
      <div className="mt-0.5 text-xs text-default-400 truncate">
        {t("flat.card.site", { site: row.site_id ? (siteName ?? t("tree.unknownSite")) : t("tree.unplaced") })}
      </div>
      <div className="mt-1">
        <HostAddresses row={row} lines={density === "compact" ? "one" : "addressed"} lead={lead} />
      </div>
    </div>
  );
}
