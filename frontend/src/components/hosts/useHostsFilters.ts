/**
 * The hosts list's filters (spec §3.2 / §3.3): the `?site=` scope, kind /
 * label / integration-owned pills, and the search box — free text, or an
 * exact IPv4 / MAC answered by the interface that owns it.
 *
 * The scope is structural (it decides which rows the tree is built from);
 * the pills and the text are a *match* the tree applies with
 * `visibleWithContext`, so a non-matching node above a match stays as
 * context. An address query matches nothing by itself: the list stays whole
 * and the page opens the path to the owner instead.
 */
import { useCallback, useMemo, useState } from "react";

import type { HostKind, HostOverview, HostOverviewInterface } from "@/api/schemas";
import { canonicalIp, findInterface, matchHost, normalizeMac } from "@/lib/hostSearch";
import { useSiteScopedFilters } from "@/lib/useSiteScope";

export interface HostsFilters {
  siteId: string | null;
  search: string;
  kind: HostKind | null;
  /** AND: a host must carry every one. */
  labelIds: string[];
  /** Integration-owned rows only (`external_source` set). */
  mirrored: boolean;
}

export const EMPTY_HOSTS_FILTERS: HostsFilters = {
  siteId: null,
  search: "",
  kind: null,
  labelIds: [],
  mirrored: false,
};

export interface AddressHit {
  /** The query as typed, trimmed. */
  query: string;
  owner: { host: HostOverview; iface: HostOverviewInterface } | null;
  /** The owner is outside the scope or the pills: not drawn, not highlighted. */
  hidden: boolean;
}

/** A partial dotted quad ("10.10.2") narrows by interface IP prefix: without
 *  it, typing an address digit by digit reads "No hosts match" until the
 *  last one. */
const PARTIAL_IP = /^\d{1,3}(\.\d{0,3}){0,3}$/;

export function useHostsFilters(rows: HostOverview[], siteNameById: (id: string) => string | undefined) {
  const [filters, setFilters] = useSiteScopedFilters<HostsFilters>(EMPTY_HOSTS_FILTERS);

  const patch = useCallback((p: Partial<HostsFilters>) => setFilters({ ...filters, ...p }), [filters, setFilters]);
  const clear = useCallback(() => setFilters({ ...EMPTY_HOSTS_FILTERS, siteId: filters.siteId }), [filters.siteId, setFilters]);

  const { siteId, kind, labelIds, mirrored } = filters;
  const query = filters.search.trim();
  const isAddress = query !== "" && (canonicalIp(query) !== null || normalizeMac(query) !== null);
  const text = isAddress ? "" : query;
  const pillsActive = kind !== null || labelIds.length > 0 || mirrored;

  /** Rows the list is built from: the scope keeps the site's hosts plus the
   *  Unplaced ones (no derived site), which show in every scope. */
  const scopedRows = useMemo(
    () => (siteId ? rows.filter((r) => r.site_id === siteId || r.site_id === null) : rows),
    [rows, siteId]
  );

  const pillMatch = useCallback(
    (r: HostOverview) =>
      (kind === null || r.kind === kind) &&
      (!mirrored || r.external_source !== null) &&
      labelIds.every((id) => r.labels.some((l) => l.id === id)),
    [kind, mirrored, labelIds]
  );

  const match = useCallback(
    (r: HostOverview) => {
      if (!pillMatch(r)) return false;
      if (!text) return true;
      if (matchHost(r, text, r.site_id ? siteNameById(r.site_id) : null)) return true;
      return PARTIAL_IP.test(text) && r.interfaces.some((i) => i.ip?.startsWith(text));
    },
    [pillMatch, text, siteNameById]
  );

  // Searched over every row, not the scoped ones: "no host owns X" must not
  // be said of an address a host in another site owns.
  const hit = useMemo<AddressHit | null>(() => {
    if (!isAddress) return null;
    const owner = findInterface(rows, query);
    const hidden = !!owner && (!scopedRows.includes(owner.host) || !pillMatch(owner.host));
    return { query, owner, hidden };
  }, [isAddress, rows, query, scopedRows, pillMatch]);

  const matched = useMemo(() => scopedRows.filter(match), [scopedRows, match]);

  return {
    filters,
    setFilters,
    patch,
    clear,
    scopedRows,
    /** Scoped rows that satisfy the pills and the text (no context rows). */
    matched,
    match,
    /** A match that narrows anything (pills or free text). */
    matchActive: pillsActive || text !== "",
    hit,
    /** Something beyond the scope narrows the list (for "Clear filters"). */
    hasFilters: pillsActive || query !== "",
  };
}

/** A string choice kept in `localStorage` for this viewer. Every access is
 *  guarded: storage can be blocked, full or absent (private windows). */
export function usePersistedChoice<T extends string>(key: string, allowed: readonly T[], fallback: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const v = localStorage.getItem(key);
      return v !== null && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
    } catch {
      return fallback;
    }
  });
  const set = useCallback(
    (v: T) => {
      setValue(v);
      try {
        localStorage.setItem(key, v);
      } catch {
        // A convenience, not state: the choice just won't survive a reload.
      }
    },
    [key]
  );
  return [value, set] as const;
}
