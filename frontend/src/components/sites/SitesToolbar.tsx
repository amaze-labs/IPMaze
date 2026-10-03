/**
 * The sites list's toolbar (spec §3.2): the Name / Utilization / Last
 * speedtest sort. Speedtest data comes only from the agent, so "Last
 * speedtest" is offered only when some site has one (#190). No search of
 * its own (#206): the global search finds a site — and the site owning an
 * address. Stateless: the page owns every value.
 */
import { Segmented } from "@/components/common/Segmented";
import { eyebrow } from "@/components/common/Section";

export const SITE_SORTS = ["name", "utilization", "seen"] as const;
export type SiteSort = (typeof SITE_SORTS)[number];

const SORT_OPTIONS: { id: SiteSort; label: string }[] = [
  { id: "name", label: "Name" },
  { id: "utilization", label: "Utilization" },
  { id: "seen", label: "Last speedtest" },
];
const SORT_OPTIONS_NO_SPEEDTEST = SORT_OPTIONS.filter((o) => o.id !== "seen");

export interface SitesToolbarProps {
  sort: SiteSort;
  onSort: (s: SiteSort) => void;
  /** Some site has a speedtest: offers the "Last speedtest" sort. */
  withSpeedtest: boolean;
}

export function SitesToolbar(p: SitesToolbarProps) {
  return (
    <div className="mb-4 flex items-center gap-2 max-md:justify-between">
      <span className={`shrink-0 ${eyebrow}`}>Sort</span>
      <Segmented
        label="Sort sites"
        value={p.sort}
        onChange={p.onSort}
        options={p.withSpeedtest ? SORT_OPTIONS : SORT_OPTIONS_NO_SPEEDTEST}
      />
    </div>
  );
}
