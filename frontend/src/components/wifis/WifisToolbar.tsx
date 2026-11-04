/**
 * The Wi-Fi list's toolbar: the Name / Security sort, the
 * `?site=` scope, and the security and band toggles with their counts.
 * Stateless: the page owns every value.
 */
import { MapPin } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { Site } from "@/api/schemas";
import { Pill } from "@/components/common/Pill";
import { eyebrow } from "@/components/common/Section";
import { Segmented } from "@/components/common/Segmented";
import { SelectInput, SelectItem } from "@/components/ui/fields";
import { SECURITY_GROUPS, type SecurityGroup } from "@/lib/wifi";

export const WIFI_SORTS = ["name", "security"] as const;
export type WifiSort = (typeof WIFI_SORTS)[number];

export const WIFI_BAND_OPTIONS = ["2.4", "5", "6"] as const;

export interface WifiFilters {
  siteId: string | null;
  security: SecurityGroup | null;
  band: string | null;
}

export const emptyWifiFilters: WifiFilters = { siteId: null, security: null, band: null };

const ALL_SITES = "__all__";

export interface WifisToolbarProps {
  filters: WifiFilters;
  onPatch: (patch: Partial<WifiFilters>) => void;
  sort: WifiSort;
  onSort: (s: WifiSort) => void;
  /** Sites some Wi-Fi reaches, by name. */
  sites: Site[];
  securityCounts: Record<SecurityGroup, number>;
}

export function WifisToolbar({ filters, onPatch, sort, onSort, sites, securityCounts }: WifisToolbarProps) {
  const { t } = useTranslation(["wifis", "common"]);
  const sortOptions: { id: WifiSort; label: string }[] = [
    { id: "name", label: t("common:fields.name") },
    { id: "security", label: t("toolbar.security") },
  ];
  return (
    <div className="mb-4 flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2 max-md:w-full max-md:justify-between">
          <span className={`shrink-0 ${eyebrow}`}>{t("toolbar.sort")}</span>
          <Segmented label={t("toolbar.sortLabel")} value={sort} onChange={onSort} options={sortOptions} />
        </div>
      </div>

      <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
        <SelectInput
          aria-label={t("toolbar.filterSite")}
          size="sm"
          placeholder={t("toolbar.allSites")}
          value={filters.siteId}
          onChange={(k) => onPatch({ siteId: k == null || k === ALL_SITES ? null : String(k) })}
          isClearable
          isDisabled={sites.length === 0}
          startContent={<MapPin size={13} className="text-default-400" />}
          className="w-full md:w-52 md:shrink-0"
        >
          {[
            <SelectItem key={ALL_SITES} id={ALL_SITES} textValue={t("toolbar.allSites")}>
              {t("toolbar.allSites")}
            </SelectItem>,
            ...sites.map((s) => (
              <SelectItem key={s.id} id={s.id} textValue={s.name}>
                {s.name}
              </SelectItem>
            )),
          ]}
        </SelectInput>
        <div className="-mx-4 flex min-w-0 items-center gap-1.5 overflow-x-auto px-4 pb-0.5 md:mx-0 md:flex-1 md:flex-wrap md:overflow-visible md:px-0 md:pb-0">
          <span className={`shrink-0 ${eyebrow}`}>{t("toolbar.security")}</span>
          {SECURITY_GROUPS.filter((g) => securityCounts[g.id] > 0).map((g) => (
            <Pill
              key={g.id}
              on={filters.security === g.id}
              onToggle={() => onPatch({ security: filters.security === g.id ? null : g.id })}
            >
              {g.label()}
              <span className="font-mono text-[11px] tabular-nums text-default-400">{securityCounts[g.id]}</span>
            </Pill>
          ))}
          <span className={`ml-2 shrink-0 ${eyebrow}`}>{t("toolbar.band")}</span>
          {WIFI_BAND_OPTIONS.map((b) => (
            <Pill key={b} on={filters.band === b} onToggle={() => onPatch({ band: filters.band === b ? null : b })}>
              <span className="font-mono">{b}</span>
            </Pill>
          ))}
        </div>
      </div>
    </div>
  );
}
