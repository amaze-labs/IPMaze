/**
 * The Wi-Fi list's toolbar: search, the Name / Security / Clients sort, the
 * `?site=` scope, and the security and band toggles with their counts.
 * Stateless: the page owns every value.
 */
import type { RefObject } from "react";
import { MapPin, Search } from "lucide-react";

import type { Site } from "@/api/schemas";
import { Pill, pillGroupLabel } from "@/components/common/Pill";
import { Segmented } from "@/components/common/Segmented";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";
import { SECURITY_GROUPS, type SecurityGroup } from "@/lib/wifi";

export const WIFI_SORTS = ["name", "security", "clients"] as const;
export type WifiSort = (typeof WIFI_SORTS)[number];

const SORT_OPTIONS: { id: WifiSort; label: string }[] = [
  { id: "name", label: "Name" },
  { id: "security", label: "Security" },
  { id: "clients", label: "Clients" },
];

export const WIFI_BAND_OPTIONS = ["2.4", "5", "6"] as const;

export interface WifiFilters {
  search: string;
  siteId: string | null;
  security: SecurityGroup | null;
  band: string | null;
}

export const emptyWifiFilters: WifiFilters = { search: "", siteId: null, security: null, band: null };

const ALL_SITES = "__all__";

export interface WifisToolbarProps {
  filters: WifiFilters;
  onPatch: (patch: Partial<WifiFilters>) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  sort: WifiSort;
  onSort: (s: WifiSort) => void;
  /** Sites some Wi-Fi reaches, by name. */
  sites: Site[];
  securityCounts: Record<SecurityGroup, number>;
}

export function WifisToolbar({ filters, onPatch, searchRef, sort, onSort, sites, securityCounts }: WifisToolbarProps) {
  return (
    <div className="mb-4 flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <TextInput
          ref={searchRef}
          aria-label="Search Wi-Fi"
          placeholder="Search SSID, description or site"
          value={filters.search}
          onValueChange={(search) => onPatch({ search })}
          isClearable
          startContent={<Search size={16} />}
          endContent={
            filters.search ? undefined : (
              <kbd className="hidden rounded-small border border-foreground/[0.1] px-1.5 font-mono text-[11px] text-default-400 md:inline">/</kbd>
            )
          }
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className="w-full min-w-0 md:w-auto md:min-w-[260px] md:flex-1"
        />
        <div className="flex items-center gap-2 max-md:w-full max-md:justify-between">
          <span className={pillGroupLabel}>Sort</span>
          <Segmented label="Sort Wi-Fi" value={sort} onChange={onSort} options={SORT_OPTIONS} />
        </div>
      </div>

      <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
        <SelectInput
          aria-label="Filter by site"
          size="sm"
          placeholder="All sites"
          value={filters.siteId}
          onChange={(k) => onPatch({ siteId: k == null || k === ALL_SITES ? null : String(k) })}
          isClearable
          isDisabled={sites.length === 0}
          startContent={<MapPin size={13} className="text-default-400" />}
          className="w-full md:w-52 md:shrink-0"
        >
          {[
            <SelectItem key={ALL_SITES} id={ALL_SITES} textValue="All sites">
              All sites
            </SelectItem>,
            ...sites.map((s) => (
              <SelectItem key={s.id} id={s.id} textValue={s.name}>
                {s.name}
              </SelectItem>
            )),
          ]}
        </SelectInput>
        <div className="-mx-4 flex min-w-0 items-center gap-1.5 overflow-x-auto px-4 pb-0.5 md:mx-0 md:flex-1 md:flex-wrap md:overflow-visible md:px-0 md:pb-0">
          <span className={pillGroupLabel}>Security</span>
          {SECURITY_GROUPS.filter((g) => securityCounts[g.id] > 0).map((g) => (
            <Pill
              key={g.id}
              on={filters.security === g.id}
              onToggle={() => onPatch({ security: filters.security === g.id ? null : g.id })}
            >
              {g.label}
              <span className="font-mono text-[11px] tabular-nums text-default-400">{securityCounts[g.id]}</span>
            </Pill>
          ))}
          <span className={`${pillGroupLabel} ml-2`}>Band</span>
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
