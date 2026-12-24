/**
 * The hosts list's filters (spec §3.2 / §3.3): the `?site=` scope and the
 * search field and the kind / label / integration-owned pills.
 *
 * Integration-owned rows (`external_source`) exist only when a sync runs, so
 * the integration-owned pill exists only while some host — any row, not just
 * the scoped ones — carries one (`anyMirrored`, #190); a `mirrored` filter
 * left on when the last such host goes is reset, never left narrowing the
 * list to nothing behind a pill that is gone.
 *
 * The scope is structural (it decides which rows the tree is built from);
 * the search and the pills are a *match* the tree applies with `visibleWithContext`, so a
 * non-matching node above a match stays as context.
 */
import { useCallback, useEffect, useMemo } from "react";
import { useSearchParams } from "react-router-dom";

import type { HostKind, HostOverview } from "@/api/schemas";
import { hostSearchFields, matchesSearch } from "@/lib/inventorySearch";
import { useSiteScopedFilters } from "@/lib/useSiteScope";

export interface HostsFilters {
  siteId: string | null;
  search: string;
  kind: HostKind | null;
  /** AND: a host must carry every one. */
  labelIds: string[];
  /** Integration-owned rows only (`external_source` set). Only offered,
   *  and only kept, while some host has one (`anyMirrored`). */
  mirrored: boolean;
}

const EMPTY_HOSTS_FILTERS: HostsFilters = {
  siteId: null,
  search: "",
  kind: null,
  labelIds: [],
  mirrored: false,
};

export function useHostsFilters(rows: HostOverview[], siteNameById: (id: string) => string | undefined) {
  // `?label=<id>` (the Labels page's "Open in Hosts") seeds the label pills.
  const [params] = useSearchParams();
  const urlLabel = params.get("label");
  const [filters, setFilters] = useSiteScopedFilters<HostsFilters>(
    urlLabel ? { ...EMPTY_HOSTS_FILTERS, labelIds: [urlLabel] } : EMPTY_HOSTS_FILTERS
  );

  const patch = useCallback((p: Partial<HostsFilters>) => setFilters({ ...filters, ...p }), [filters, setFilters]);
  const clear = useCallback(() => setFilters({ ...EMPTY_HOSTS_FILTERS, siteId: filters.siteId }), [filters.siteId, setFilters]);

  // Over every row, not the scoped ones: the pill is about the inventory.
  const anyMirrored = useMemo(() => rows.some((r) => r.external_source != null), [rows]);
  useEffect(() => {
    if (filters.mirrored && !anyMirrored) setFilters({ ...filters, mirrored: false });
  }, [anyMirrored, filters, setFilters]);

  const { siteId, search, kind, labelIds } = filters;
  const mirrored = filters.mirrored && anyMirrored;
  const filtersActive = search.trim() !== "" || kind !== null || labelIds.length > 0 || mirrored;

  /** Rows the list is built from: the scope keeps the site's hosts plus the
   *  Unplaced ones (no derived site), which show in every scope. */
  const scopedRows = useMemo(
    () => (siteId ? rows.filter((r) => r.site_id === siteId || r.site_id === null) : rows),
    [rows, siteId]
  );

  const match = useCallback(
    (r: HostOverview) =>
      matchesSearch(search, hostSearchFields(r, r.site_id ? siteNameById(r.site_id) : undefined)) &&
      (kind === null || r.kind === kind) &&
      (!mirrored || r.external_source !== null) &&
      labelIds.every((id) => r.labels.some((l) => l.id === id)),
    [search, siteNameById, kind, mirrored, labelIds]
  );

  const matched = useMemo(() => scopedRows.filter(match), [scopedRows, match]);

  return {
    filters,
    setFilters,
    patch,
    clear,
    scopedRows,
    /** Scoped rows that satisfy the search and the pills (no context rows). */
    matched,
    match,
    /** A match that narrows anything. */
    matchActive: filtersActive,
    /** Something beyond the scope narrows the list (for "Clear filters"). */
    hasFilters: filtersActive,
    /** Some host is integration-owned: the toolbar offers that pill. */
    anyMirrored,
  };
}
