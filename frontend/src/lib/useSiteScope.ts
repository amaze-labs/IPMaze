import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";

/**
 * Query-string key carrying the site a list page is scoped to.
 *
 * The site the user is working in travels in the URL rather than in a
 * global store: it survives a reload, it can be linked and bookmarked,
 * and the address bar never disagrees with the filter bar. The sidebar
 * appends it to the entries whose page can be narrowed by site, so
 * opening a site and then clicking "Hosts" lands on that site's hosts.
 */
export const SITE_PARAM = "site";

/** Any filter set that can be narrowed to a single site. */
interface SiteScopable {
  siteId: string | null;
}

/**
 * `useState` for a page's filters, with `siteId` mirrored into `?site=`.
 *
 * Both directions are wired: the param seeds the filters on mount and
 * follows later navigations to the same page (clicking the sidebar entry
 * while already there, or Back), and picking or clearing the site in the
 * filter bar rewrites the param — with `replace`, so a filter change is
 * not a history entry.
 */
export function useSiteScopedFilters<T extends SiteScopable>(
  empty: T
): [T, (next: T) => void] {
  const [params, setParams] = useSearchParams();
  const urlSite = params.get(SITE_PARAM);
  const [filters, setFilters] = useState<T>(() => ({
    ...empty,
    siteId: urlSite,
  }));

  // URL → filters. Only fires when the param actually changes, so it
  // never fights the setter below.
  useEffect(() => {
    setFilters((f) => (f.siteId === urlSite ? f : { ...f, siteId: urlSite }));
  }, [urlSite]);

  const update = useCallback(
    (next: T) => {
      setFilters(next);
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          if (next.siteId) p.set(SITE_PARAM, next.siteId);
          else p.delete(SITE_PARAM);
          return p;
        },
        { replace: true }
      );
    },
    [setParams]
  );

  return [filters, update];
}

/**
 * A path on the same page with the current `?site=` kept.
 *
 * For split views and boards whose selection is the route
 * (`/networks/:id`, `/vips/:id`, `/clusters/:id`): selecting a row must
 * not drop the scope, or the list would widen to every site under the
 * user's click.
 */
export function useKeepSite(): (path: string) => string {
  const [params] = useSearchParams();
  const site = params.get(SITE_PARAM);
  return useCallback(
    (path: string) => (site ? `${path}?${SITE_PARAM}=${encodeURIComponent(site)}` : path),
    [site]
  );
}
