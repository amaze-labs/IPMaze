// Fill the offline copy (#331) with the WHOLE active workspace, not only the
// pages opened on this device: every list the pages read, then every
// object's detail read model. Each call goes through `apiFetch`, which saves
// it — so the copy holds exactly the URLs the pages ask for. A page that
// starts reading a new endpoint for its detail adds it here
// (scripts/check-offline-fill.mjs fails the build otherwise).
//
// Runs after sign-in / a workspace switch, then whenever the last full fill
// of that workspace (kept across reloads) is over 30 minutes old and the tab
// is visible, a few requests at a time, and stops as soon as a request is
// answered from the copy (IPMaze is unreachable: there is nothing to refresh).
// A fill counts as full only when every response was read AND written (#537);
// one that left something out says so and runs again after 5 minutes, then 10,
// 20, 40 and at most an hour while it keeps failing (#755); one cut short by
// the network as soon as it is back.

import { useEffect } from "react";

import { listApplianceLinks, listAppliances, listAppliancesOverview } from "@/api/endpoints/appliances";
import { getAppVersion } from "@/api/endpoints/auth";
import { listBonds } from "@/api/endpoints/bonds";
import { listClusters } from "@/api/endpoints/clusters";
import { getCounts } from "@/api/endpoints/counts";
import { listHostLinks, listInterfaceBridges } from "@/api/endpoints/hostLinks";
import { listHosts, listHostsOverview } from "@/api/endpoints/hosts";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listLabels } from "@/api/endpoints/labels";
import { listNetworkAddresses, listNetworks, listNetworkUsage } from "@/api/endpoints/networks";
import { listMeshSites, listOverlayMembers, listOverlayRoutes, listOverlays } from "@/api/endpoints/overlays";
import { listPages } from "@/api/endpoints/pages";
import { getSite, listSiteSpeedtests, listSites, listSitesOverview } from "@/api/endpoints/sites";
import { listSiteVpns } from "@/api/endpoints/siteVpns";
import { getNavLinks } from "@/api/endpoints/ui";
import { getSiteAccess } from "@/api/endpoints/tenants";
import { listVips } from "@/api/endpoints/vips";
import { getWifi, listWifis, listWifisOverview } from "@/api/endpoints/wifis";
import { getWifiVault } from "@/api/endpoints/wifiVault";
import { ApiError } from "@/api/client";
import {
  copyMisses, type FillRecord, forgetScope, isShowingCopy, readFill, rememberRows, saveFill, setFillProgress,
  useOfflineCopyOn, wifiSwaps,
} from "@/api/offlineCache";
import { useTenant } from "@/auth/TenantContext";
import { limitKey } from "@/lib/siteLimit";

const EVERY_MS = 30 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;
const MAX_RETRY_MS = 60 * 60 * 1000;
const PARALLEL = 4;

type Job = () => Promise<unknown>;

// IPMaze couldn't answer. Any other refusal (deleted meanwhile, not allowed
// for this role) IS the answer: the page shows the same online, and trying
// again would never end.
const unanswered = (err: unknown) => err instanceof ApiError && (err.status === 0 || err.status === 429 || err.status >= 500);

/** How many jobs got no answer. */
async function runAll(jobs: Job[], stop: () => boolean, onDone: (done: number) => void): Promise<number> {
  let next = 0;
  let done = 0;
  let failed = 0;
  const worker = async () => {
    while (next < jobs.length && !stop()) {
      const job = jobs[next++];
      await job().catch((err) => {
        if (unanswered(err)) failed++;
      });
      onDone(++done);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return failed;
}

/** How many responses are missing from the copy; null when it stopped before
 *  the end (another workspace, IPMaze unreachable). */
async function prefetchWorkspace(scope: string | null, limited: boolean, passwords: boolean, stop: () => boolean): Promise<number | null> {
  const halt = () => stop() || isShowingCopy() || !navigator.onLine;
  const before = await copyMisses();
  // The lists the details below are read off: without one of them there is
  // nothing to go on with, so only those are here.
  const [sites, wifis, networks, overlays] = await Promise.all([listSites(), listWifis(), listNetworks(), listOverlays()]);
  if (halt()) return null;
  // An overview list carries the very rows its single-row query answers: they
  // are saved from it, not asked again one by one (#755). A job like the
  // others: a list that fails leaves out its own rows and nothing else.
  const withRows =
    <T,>(list: () => Promise<T[]>, path: string, param: string, idOf: (row: T) => string): Job =>
    async () => {
      const asked = wifiSwaps(scope);
      const rows = await list();
      if (!halt()) await rememberRows(path, param, rows, idOf, scope, asked);
    };
  const jobs: Job[] = [
    withRows(listHostsOverview, "/api/hosts/overview", "host_id", (h) => h.id),
    withRows(listSitesOverview, "/api/sites/overview", "site_id", (s) => s.site_id),
    withRows(listAppliancesOverview, "/api/appliances/overview", "appliance_id", (a) => a.id),
    withRows(listWifisOverview, "/api/wifis/overview", "wifi_id", (w) => w.wifi_id),
    getCounts, listNetworkUsage, listHosts, listClusters, listLabels, listAppliances,
    listVips, listInterfaces, () => listSiteVpns(), listHostLinks, () => listBonds(), listApplianceLinks,
    listInterfaceBridges, getNavLinks, getAppVersion,
    // What an access kept to some sites (#742) is refused is not missing.
    ...(limited ? [getSiteAccess] : [listPages]),
    ...(passwords ? [() => getWifiVault()] : []),
    ...sites.flatMap((s) => [
      () => getSite(s.id),
      () => listSiteVpns(s.id),
      ...(s.latest_speedtest ? [() => listSiteSpeedtests(s.id, { limit: 1000 })] : []),
    ]),
    ...wifis.map((w) => () => getWifi(w.id)),
    ...networks.map((n) => () => listNetworkAddresses(n.id)),
    ...overlays.flatMap((o) => [() => listOverlayRoutes(o.id), () => listOverlayMembers(o.id), () => listMeshSites(o.id)]),
  ];
  const progress = (done: number) => {
    if (!stop()) setFillProgress(scope, { done, total: jobs.length });
  };
  progress(0);
  const failed = await runAll(jobs, halt, progress);
  if (halt()) return null;
  return failed + (await copyMisses()) - before;
}

const retryDelayMs = (failures: number) =>
  Math.min(RETRY_MS * 2 ** Math.max(0, failures - 1), MAX_RETRY_MS);

const isDue = (last: FillRecord | null) =>
  !last || Date.now() - last.triedAt >= (last.missing > 0 ? retryDelayMs(last.failures ?? 1) : EVERY_MS);

/** Keep the offline copy of the active workspace filled — only while the
 *  account keeps one on this device (#398). */
export function useOfflinePrefetch(scope: string | null) {
  const on = useOfflineCopyOn();
  const { tenants, refreshTenants } = useTenant();
  // The access it is filled with (#742): another one starts over.
  const sites = tenants.find((w) => w.id === scope)?.sites;
  const sees = limitKey(sites);
  const passwords = !sites || sites.wifi_passwords;
  useEffect(() => {
    if (!on) return;
    let cancelled = false;
    let running = false;
    const fill = async () => {
      // Read even offline: Settings says what the copy holds.
      let last = await readFill(scope);
      if (cancelled) return;
      // With no record nobody knows whose access filled what is there; offline
      // it stays, it is all there is to read.
      if (last ? (last.sees ?? "") !== sees : navigator.onLine) {
        await forgetScope(scope);
        last = null;
      }
      if (cancelled || !navigator.onLine || !isDue(last)) return;
      // Written before the first answer: a fill cut short says it too.
      if (!last) await saveFill(scope, (last = { savedAt: null, triedAt: 0, missing: 0, sees }));
      // As it is now: a tab may be open since before it changed.
      if (scope !== null) await refreshTenants();
      let missing: number | null;
      try {
        missing = await prefetchWorkspace(scope, sees !== "", passwords, () => cancelled);
      } catch {
        // Record the failure and back off so a failing list doesn't retry
        // every minute forever (#755).
        if (!cancelled && navigator.onLine && !isShowingCopy()) {
          await saveFill(scope, {
            savedAt: last.savedAt,
            triedAt: Date.now(),
            missing: Math.max(last.missing, 1),
            sees,
            failures: (last.failures ?? 0) + 1,
          });
        }
        return;
      }
      if (missing === null || cancelled) return;
      const now = Date.now();
      await saveFill(scope, {
        savedAt: missing ? last.savedAt : now,
        triedAt: now,
        missing,
        sees,
        failures: missing ? (last.failures ?? 0) + 1 : 0,
      });
    };
    const tick = () => {
      if (cancelled || running || document.hidden) return;
      running = true;
      fill()
        .catch(() => undefined)
        .finally(() => {
          running = false;
          setFillProgress(scope, null);
        });
    };
    // Let the page's own queries go first.
    const first = window.setTimeout(tick, 1_000);
    const timer = window.setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    // Cut short by the network: go on as soon as it is back.
    window.addEventListener("online", tick);
    return () => {
      cancelled = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("online", tick);
    };
  }, [scope, on, sees, passwords, refreshTenants]);
}
