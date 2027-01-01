// Fill the offline copy (#331) with the WHOLE active workspace, not only the
// pages opened on this device: every list the pages read, then every
// object's detail read model. Each call goes through `apiFetch`, which saves
// it — so the copy holds exactly the URLs the pages ask for. A page that
// starts reading a new endpoint for its detail adds it here
// (scripts/check-offline-fill.mjs fails the build otherwise).
//
// Runs after sign-in / a workspace switch, then whenever the last full fill
// of that workspace (kept across reloads) is over 30 minutes old and the tab
// is visible, in one tab of the browser at a time (#755), a few requests at a
// time (one, once answers are slow), and stops as soon as a request is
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
import { listInLineOverview } from "@/api/endpoints/inLineDevices";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listLabels } from "@/api/endpoints/labels";
import { listNetworkAddresses, listNetworks, listNetworkUsage } from "@/api/endpoints/networks";
import { listMeshSites, listOverlayMembers, listOverlayRoutes, listOverlays } from "@/api/endpoints/overlays";
import { listPages } from "@/api/endpoints/pages";
import { listSiteSpeedtests, listSites, listSitesOverview } from "@/api/endpoints/sites";
import { listSiteVpns } from "@/api/endpoints/siteVpns";
import { getNavLinks } from "@/api/endpoints/ui";
import { getSiteAccess } from "@/api/endpoints/tenants";
import { listVips } from "@/api/endpoints/vips";
import { listWifis, listWifisOverview } from "@/api/endpoints/wifis";
import { getWifiVault } from "@/api/endpoints/wifiVault";
import { ApiError } from "@/api/client";
import {
  copyCut, copyMisses, type FillRecord, forgetScope, isShowingCopy, type KnownAnswer, measuredBytes, readFill, rememberAnswers,
  saveFill, setFillProgress, startMeasuring, useOfflineCopyOn,
} from "@/api/offlineCache";
import { useTenant } from "@/auth/TenantContext";
import { limitKey } from "@/lib/siteLimit";

const EVERY_MS = 30 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;
const MAX_RETRY_MS = 60 * 60 * 1000;
const PARALLEL = 4;
// An answer slower than this: IPMaze has enough to do.
const SLOW_MS = 500;
const FILL_LOCK = "ipmaze.offline-fill";

type Job = () => Promise<unknown>;

// IPMaze couldn't answer. Any other refusal (deleted meanwhile, not allowed
// for this role) IS the answer: the page shows the same online, and trying
// again would never end.
const unanswered = (err: unknown) => err instanceof ApiError && (err.status === 0 || err.status === 429 || err.status >= 500);

/** How many jobs got no answer. After a slow one its worker ends, down to the
 *  last: fewer at a time, never a pause, because a tab in the background has
 *  its timers slowed to one a minute. */
async function runAll(jobs: Job[], stop: () => boolean, onDone: (done: number) => void): Promise<number> {
  let next = 0;
  let done = 0;
  let failed = 0;
  let workers = PARALLEL;
  const worker = async () => {
    while (next < jobs.length && !stop()) {
      const job = jobs[next++];
      const started = performance.now();
      await job().catch((err) => {
        if (unanswered(err)) failed++;
      });
      onDone(++done);
      if (workers > 1 && performance.now() - started > SLOW_MS) {
        workers--;
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return failed;
}

/** How many responses are missing from the copy; null when it stopped before
 *  the end (another workspace, IPMaze unreachable). */
async function prefetchWorkspace(scope: string | null, limited: boolean, passwords: boolean, stop: () => boolean): Promise<number | null> {
  // Kept: with IPMaze back a moment later, what was skipped meanwhile would
  // pass for saved.
  let halted = false;
  const halt = () => (halted ||= stop() || isShowingCopy() || !navigator.onLine);
  const before = await copyMisses();
  const askedFirst = copyCut();
  // The lists the details below are read off: without one of them there is
  // nothing to go on with, so only those are here.
  const [sites, wifis, networks, overlays] = await Promise.all([listSites(), listWifis(), listNetworks(), listOverlays()]);
  if (halt()) return null;
  // A list carries the very rows its single-row query answers: they are saved
  // from it, not asked again one by one (#755). A job like the others: a list
  // that fails leaves out its own rows and nothing else.
  const withRows =
    <T,>(list: () => Promise<T[]>, answers: (rows: T[]) => KnownAnswer[]): Job =>
    async () => {
      const asked = copyCut();
      await rememberAnswers(answers(await list()), scope, asked, halt);
    };
  const jobs: Job[] = [
    withRows(listHostsOverview, (rows) => rows.map((h) => ({ path: `/api/hosts/overview?host_id=${h.id}`, body: [h] }))),
    withRows(listSitesOverview, (rows) => rows.map((s) => ({ path: `/api/sites/overview?site_id=${s.site_id}`, body: [s] }))),
    withRows(listAppliancesOverview, (rows) => rows.map((a) => ({ path: `/api/appliances/overview?appliance_id=${a.id}`, body: [a] }))),
    withRows(listInLineOverview, (rows) => rows.map((d) => ({ path: `/api/in-line-devices/overview?device_id=${d.id}`, body: [d] }))),
    withRows(listWifisOverview, (rows) => rows.map((w) => ({ path: `/api/wifis/overview?wifi_id=${w.wifi_id}`, body: [w] }))),
    withRows(listAppliances, (rows) => [{ path: `/api/appliances?kind=vnet`, body: rows.filter((a) => a.kind === "vnet") }]),
    // A site's tunnels are the ones with an end there.
    withRows(() => listSiteVpns(), (rows) => sites.map((s) => ({
      path: `/api/site-vpns?site_id=${s.id}`,
      body: rows.filter((v) => v.site_a_id === s.id || v.site_b_id === s.id),
    }))),
    () => rememberAnswers(
      [
        ...sites.map((s) => ({ path: `/api/sites/${s.id}`, body: s })),
        ...wifis.map((w) => ({ path: `/api/wifis/${w.id}`, body: w })),
      ],
      scope, askedFirst, halt,
    ),
    getCounts, listNetworkUsage, listHosts, listClusters, listLabels,
    listVips, listInterfaces, listHostLinks, () => listBonds(), listApplianceLinks,
    listInterfaceBridges, getNavLinks, getAppVersion,
    // What an access kept to some sites (#742) is refused is not missing.
    ...(limited ? [getSiteAccess] : [listPages]),
    ...(passwords ? [() => getWifiVault()] : []),
    ...sites.filter((s) => s.latest_speedtest).map((s) => () => listSiteSpeedtests(s.id, { limit: 1000 })),
    ...networks.map((n) => () => listNetworkAddresses(n.id)),
    ...overlays.flatMap((o) => [() => listOverlayRoutes(o.id), () => listOverlayMembers(o.id), () => listMeshSites(o.id)]),
  ];
  const progress = (done: number) => {
    if (!stop()) setFillProgress(scope, { done, total: jobs.length });
  };
  progress(0);
  const failed = await runAll(jobs, halt, progress);
  if (stop() || !navigator.onLine) return null;
  // One heavy list that a proxy gives up on (504) must not start it all over
  // every minute (#755): cut short after it began well, it is incomplete.
  return failed + (halted ? 1 : 0) + (await copyMisses()) - before;
}

const retryDelayMs = (failures: number) =>
  Math.min(RETRY_MS * 2 ** Math.max(0, failures - 1), MAX_RETRY_MS);

const isDue = (last: FillRecord | null) =>
  !last || Date.now() - last.triedAt >= (last.missing > 0 ? retryDelayMs(last.failures ?? 1) : EVERY_MS);

/** Run `job` while no other tab of this browser is filling (#755): they share
 *  the copy. A tab that waits goes on as soon as the other ends or is closed,
 *  and after 30 minutes anyway: the other may be suspended, lock in hand. If it
 *  is only slow, both fill: more requests, the same copy. */
async function oneTabAtATime(closing: AbortSignal, job: () => Promise<void>): Promise<void> {
  if (!navigator.locks) return job();
  const wait = new AbortController();
  const giveUp = () => wait.abort();
  closing.addEventListener("abort", giveUp);
  const timer = window.setTimeout(giveUp, EVERY_MS);
  let started = false;
  const start = () => {
    started = true;
    window.clearTimeout(timer);
    return job();
  };
  try {
    await navigator.locks.request(FILL_LOCK, { signal: wait.signal }, start);
  } catch (err) {
    if (started || closing.aborted) throw err;
    await start();
  } finally {
    window.clearTimeout(timer);
    closing.removeEventListener("abort", giveUp);
  }
}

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
    const closing = new AbortController();
    // The record as it is now, once a copy filled with another access is gone.
    const current = async (alone: boolean) => {
      // Read even offline: Settings says what the copy holds.
      const last = await readFill(scope, sees);
      if (cancelled) return last;
      // With no record nobody knows whose access filled what is there; offline
      // it stays, it is all there is to read. Not while another tab may be
      // filling it: that one has just written its record, or is about to.
      if (last ? (last.sees ?? "") === sees : !alone || !navigator.onLine) return last;
      await forgetScope(scope);
      return null;
    };
    const due = (last: FillRecord | null) => !cancelled && navigator.onLine && isDue(last);
    const fill = async () => {
      // Before the lock: a copy of another access never waits for it.
      if (!due(await current(false))) return;
      await oneTabAtATime(closing.signal, async () => {
        // Again: the tab that had the lock may have filled it.
        const last = await current(true);
        if (!document.hidden && due(last)) await refill(last);
      });
    };
    const refill = async (last: FillRecord | null) => {
      // Written before the first answer: a fill cut short says it too.
      if (!last) await saveFill(scope, (last = { savedAt: null, triedAt: 0, missing: 0, sees }));
      // As it is now: a tab may be open since before it changed.
      if (scope !== null) await refreshTenants();
      let missing: number | null;
      // Or something was taken out of the copy, here or in another tab.
      const cut = copyCut();
      const stopped = () => cancelled || copyCut() !== cut;
      startMeasuring();
      try {
        missing = await prefetchWorkspace(scope, sees !== "", passwords, stopped);
      } catch {
        // Record the failure and back off so a failing list doesn't retry
        // every minute forever (#755).
        if (!stopped() && navigator.onLine && !isShowingCopy()) {
          await saveFill(scope, {
            ...last,
            triedAt: Date.now(),
            missing: Math.max(last.missing, 1),
            sees,
            failures: (last.failures ?? 0) + 1,
          });
        }
        return;
      }
      if (missing === null) return;
      const bytes = await measuredBytes();
      if (stopped()) return;
      const now = Date.now();
      await saveFill(scope, {
        savedAt: missing ? last.savedAt : now,
        bytes: missing ? last.bytes : bytes,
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
      closing.abort();
      window.clearTimeout(first);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("online", tick);
    };
  }, [scope, on, sees, passwords, refreshTenants]);
}
