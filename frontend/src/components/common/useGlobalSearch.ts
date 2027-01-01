import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { APPLIANCES_OVERVIEW_KEY, listAppliancesOverview } from "@/api/endpoints/appliances";
import { listClusters } from "@/api/endpoints/clusters";
import { getCounts } from "@/api/endpoints/counts";
import { listHostsOverview } from "@/api/endpoints/hosts";
import { IN_LINE_OVERVIEW_KEY, listInLineOverview } from "@/api/endpoints/inLineDevices";
import { listLabels } from "@/api/endpoints/labels";
import { listNetworks } from "@/api/endpoints/networks";
import { listOverlays } from "@/api/endpoints/overlays";
import { search } from "@/api/endpoints/search";
import { listSites, listSitesOverview, SITES_OVERVIEW_KEY } from "@/api/endpoints/sites";
import { listVips } from "@/api/endpoints/vips";
import { listWifis } from "@/api/endpoints/wifis";
import { useOfflineStatus } from "@/api/offlineCache";
import type { InLineKind, SearchAnswer } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { KIND_LABEL as APPLIANCE_LABEL } from "@/components/appliances/parts";
import { isDown, PAUSE_MS } from "@/components/common/useChoices";
import { IN_LINE_ICON, inLineKind } from "@/components/inLine/parts";
import { COUNTS_KEY } from "@/lib/counts";
import { SEARCH_IN_BROWSER_MAX, searchLists } from "@/lib/search";

interface GlobalSearch {
  answer: SearchAnswer;
  /** The rows are an older text's, or there are none yet. */
  searching: boolean;
  failed: boolean;
}

const NOTHING: SearchAnswer = { hits: [] };

/**
 * What the palette's text finds, documentation pages aside (#752). A small
 * workspace is searched here, in the lists the pages load anyway; a large one
 * by the API, and then none of those lists is asked for. Offline it is always
 * the lists, from the copy. While the counts aren't known, neither: the lists
 * of a large workspace are never started on a guess.
 */
export function useGlobalSearch(query: string, isOpen: boolean): GlobalSearch {
  const text = query.trim();
  const { offline } = useOfflineStatus();
  const { activeTenantId } = useTenant();
  const counts = useQuery({ queryKey: COUNTS_KEY, queryFn: getCounts, enabled: isOpen });
  const small = counts.data && counts.data.hosts + counts.data.appliances <= SEARCH_IN_BROWSER_MAX;
  const here = isOpen && (offline || !!small);
  const remote = isOpen && !here && (!!counts.data || counts.isError);

  // The API doesn't know the user's language: it is told the kinds the text names.
  const lower = text.toLowerCase();
  const kinds = useMemo(
    () => (lower ? Object.entries(APPLIANCE_LABEL).flatMap(([kind, label]) => (label.toLowerCase().includes(lower) ? [kind] : [])) : []),
    [lower],
  );
  const inLineKinds = useMemo(
    () => (lower ? (Object.keys(IN_LINE_ICON) as InLineKind[]).filter((k) => inLineKind(k).toLowerCase().includes(lower)) : []),
    [lower],
  );

  // ---- in the browser
  const sites = useQuery({ queryKey: ["sites"], queryFn: listSites, enabled: here });
  const sitesOverview = useQuery({ queryKey: SITES_OVERVIEW_KEY, queryFn: listSitesOverview, enabled: here });
  const networks = useQuery({ queryKey: ["networks"], queryFn: listNetworks, enabled: here });
  const overlays = useQuery({ queryKey: ["overlays"], queryFn: listOverlays, enabled: here });
  const hosts = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview, enabled: here });
  const appliances = useQuery({ queryKey: APPLIANCES_OVERVIEW_KEY, queryFn: listAppliancesOverview, enabled: here });
  const vips = useQuery({ queryKey: ["vips"], queryFn: listVips, enabled: here });
  const clusters = useQuery({ queryKey: ["clusters"], queryFn: listClusters, enabled: here });
  const wifis = useQuery({ queryKey: ["wifis"], queryFn: listWifis, enabled: here });
  const labels = useQuery({ queryKey: ["labels"], queryFn: listLabels, enabled: here });
  const inLine = useQuery({ queryKey: IN_LINE_OVERVIEW_KEY, queryFn: listInLineOverview, enabled: here });
  const loads = [sites, sitesOverview, networks, overlays, hosts, appliances, vips, clusters, wifis, labels, inLine];
  // Only while open: with thousands of hosts a closed palette slowed every page (#615).
  const found = useMemo(
    () =>
      here
        ? searchLists(
            text,
            {
              sites: sites.data ?? [],
              sitesOverview: sitesOverview.data ?? [],
              networks: networks.data ?? [],
              overlays: overlays.data ?? [],
              hosts: hosts.data ?? [],
              appliances: appliances.data ?? [],
              vips: vips.data ?? [],
              clusters: clusters.data ?? [],
              wifis: wifis.data ?? [],
              labels: labels.data ?? [],
              inLine: inLine.data ?? [],
            },
            kinds,
            inLineKinds,
          )
        : NOTHING,
    [
      here,
      text,
      kinds,
      inLineKinds,
      sites.data,
      sitesOverview.data,
      networks.data,
      overlays.data,
      hosts.data,
      appliances.data,
      vips.data,
      clusters.data,
      wifis.data,
      labels.data,
      inLine.data,
    ],
  );

  // ---- by the API, once the typing rests; an empty text has nothing to wait for
  const [rested, setRested] = useState("");
  useEffect(() => {
    if (!text) return setRested("");
    const timer = setTimeout(() => setRested(text), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text]);
  const settled = rested === text;
  const asked = useQuery({
    queryKey: ["search", activeTenantId, text, kinds, inLineKinds],
    queryFn: ({ signal }) => search(text, kinds, inLineKinds, signal),
    enabled: remote && settled,
    // The older text's rows while the new ones come, never another workspace's.
    // Written here and not `keepPreviousData`: a function that stays the same is
    // not called again, and its rows would outlive the reset of a switch.
    placeholderData: (previous, query) => (query?.queryKey[1] === activeTenantId ? previous : undefined),
    staleTime: 0,
    retry: (failures, error) => failures < 1 && !isDown(error),
  });
  // A search is never in the offline copy, so its failure alone doesn't say
  // there is one. The counts are: reading them again turns the app offline, and
  // the search to the lists, without asking a server that is back for them.
  const { refetch: readCounts } = counts;
  useEffect(() => {
    if (isDown(asked.error)) void readCounts();
  }, [asked.error, readCounts]);

  if (here) {
    return {
      answer: found,
      searching: loads.some((l) => l.isLoading),
      failed: loads.some((l) => l.isError && !l.data),
    };
  }
  const checking = isDown(asked.error) && counts.isFetching;
  const failed = settled && asked.isError && !checking;
  return { answer: asked.data ?? NOTHING, searching: !failed && (!settled || !asked.data || asked.isPlaceholderData), failed };
}
