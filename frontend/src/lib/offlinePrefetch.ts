// Fill the offline copy (#331) with the WHOLE active workspace, not only the
// pages opened on this device: every list the pages read, then every
// object's detail read model. Each call goes through `apiFetch`, which saves
// it — so the copy holds exactly the URLs the pages ask for. A page that
// starts reading a new endpoint for its detail adds it here.
//
// Runs after sign-in / a workspace switch, then whenever the last full fill
// of that workspace (kept across reloads) is over 30 minutes old and the tab
// is visible, a few requests at a time, and stops as soon as a request is
// answered from the copy (IPMaze is unreachable: there is nothing to refresh).

import { useEffect } from "react";

import { getApplianceOverview, listApplianceLinks, listAppliances, listAppliancesOverview } from "@/api/endpoints/appliances";
import { getAppVersion } from "@/api/endpoints/auth";
import { listBonds } from "@/api/endpoints/bonds";
import { listClusters } from "@/api/endpoints/clusters";
import { listHostLinks, listInterfaceBridges } from "@/api/endpoints/hostLinks";
import { getHostOverview, listHosts, listHostsOverview } from "@/api/endpoints/hosts";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listLabels } from "@/api/endpoints/labels";
import { listNetworkAddresses, listNetworks, listNetworkUsage } from "@/api/endpoints/networks";
import { listMeshSites, listOverlayRoutes, listOverlays } from "@/api/endpoints/overlays";
import { getSite, getSiteOverview, listSiteSpeedtests, listSites, listSitesOverview } from "@/api/endpoints/sites";
import { listSiteVpns } from "@/api/endpoints/siteVpns";
import { getNavLinks } from "@/api/endpoints/ui";
import { listVips } from "@/api/endpoints/vips";
import { getWifi, getWifiOverview, listWifis, listWifisOverview } from "@/api/endpoints/wifis";
import { getWifiVault } from "@/api/endpoints/wifiVault";
import { filledAt, isShowingCopy, setFilledAt, useOfflineCopyOn } from "@/api/offlineCache";

const EVERY_MS = 30 * 60 * 1000;
const PARALLEL = 4;

type Job = () => Promise<unknown>;

async function runAll(jobs: Job[], stop: () => boolean) {
  let next = 0;
  const worker = async () => {
    while (next < jobs.length && !stop()) {
      const job = jobs[next++];
      await job().catch(() => undefined);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
}

/** True when the whole workspace was read live (nothing came from the copy). */
async function prefetchWorkspace(stop: () => boolean): Promise<boolean> {
  const halt = () => stop() || isShowingCopy();
  // The lists — the details below are read off the first ones.
  const [hosts, sites, appliances, wifis, networks, overlays] = await Promise.all([
    listHostsOverview(),
    listSites(),
    listAppliancesOverview(),
    listWifis(),
    listNetworks(),
    listOverlays(),
  ]);
  if (halt()) return false;
  const jobs: Job[] = [
    listSitesOverview, listWifisOverview, listNetworkUsage, listHosts, listClusters, listLabels, listAppliances,
    listVips, listInterfaces, () => listSiteVpns(), listHostLinks, () => listBonds(), listApplianceLinks,
    listInterfaceBridges, getNavLinks, getAppVersion, () => getWifiVault(),
    ...hosts.map((h) => () => getHostOverview(h.id)),
    ...sites.flatMap((s) => [
      () => getSiteOverview(s.id),
      () => getSite(s.id),
      () => listSiteVpns(s.id),
      ...(s.latest_speedtest ? [() => listSiteSpeedtests(s.id, { limit: 1000 })] : []),
    ]),
    ...appliances.map((a) => () => getApplianceOverview(a.id)),
    ...wifis.flatMap((w) => [() => getWifiOverview(w.id), () => getWifi(w.id)]),
    ...networks.map((n) => () => listNetworkAddresses(n.id)),
    ...overlays.flatMap((o) => [() => listOverlayRoutes(o.id), () => listMeshSites(o.id)]),
  ];
  await runAll(jobs, halt);
  return !halt();
}

/** Keep the offline copy of the active workspace filled — only while the
 *  account keeps one on this device (#398). */
export function useOfflinePrefetch(scope: string | null) {
  const on = useOfflineCopyOn();
  useEffect(() => {
    if (!on) return;
    let cancelled = false;
    let running = false;
    const tick = () => {
      if (cancelled || running || document.hidden || Date.now() - filledAt(scope) < EVERY_MS) return;
      running = true;
      prefetchWorkspace(() => cancelled)
        .then((done) => {
          if (done) setFilledAt(scope, Date.now());
        })
        .catch(() => undefined)
        .finally(() => {
          running = false;
        });
    };
    // Let the page's own queries go first.
    const first = window.setTimeout(tick, 5_000);
    const timer = window.setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      cancelled = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [scope, on]);
}
