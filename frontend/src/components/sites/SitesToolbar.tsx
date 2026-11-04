/**
 * The sites list's toolbar (spec §3.2): the Name / Utilization / Last
 * speedtest sort. Speedtest data comes only from the agent, so "Last
 * speedtest" is offered only when some site has one (#190). No search of
 * its own (#206): the global search finds a site — and the site owning an
 * address. Stateless: the page owns every value.
 */
import { useTranslation } from "react-i18next";

import { Segmented } from "@/components/common/Segmented";
import { eyebrow } from "@/components/common/Section";

export const SITE_SORTS = ["name", "utilization", "seen"] as const;
export type SiteSort = (typeof SITE_SORTS)[number];

const SORT_KEYS = {
  name: "toolbar.sort.name",
  utilization: "toolbar.sort.utilization",
  seen: "toolbar.sort.seen",
} as const;

export interface SitesToolbarProps {
  sort: SiteSort;
  onSort: (s: SiteSort) => void;
  /** Some site has a speedtest: offers the "Last speedtest" sort. */
  withSpeedtest: boolean;
}

export function SitesToolbar(p: SitesToolbarProps) {
  const { t } = useTranslation("sites");
  const options = SITE_SORTS.filter((id) => p.withSpeedtest || id !== "seen").map((id) => ({
    id,
    label: t(SORT_KEYS[id]),
  }));
  return (
    <div className="mb-4 flex items-center gap-2 max-md:justify-between">
      <span className={`shrink-0 ${eyebrow}`}>{t("toolbar.sort.label")}</span>
      <Segmented
        label={t("toolbar.sort.aria")}
        value={p.sort}
        onChange={p.onSort}
        options={options}
      />
    </div>
  );
}
