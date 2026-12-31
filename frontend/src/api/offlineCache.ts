// Read-only offline copy of the workspace (#331).
//
// Network first, always: `apiFetch` sends every request, saves each
// successful GET here, and only when the request FAILS (the fetch throws, or
// a reverse proxy says IPMaze is down with 502 / 503 / 504) answers the GET
// from this copy. Online, nothing stale is ever shown.
//
// It lives in the page, not in the service worker, on purpose: the worker
// keeps `/api/*` NetworkOnly (see vite.config.ts), so login and OIDC
// responses never meet a cache. The key carries the scope (`X-Tenant-ID`)
// as a fake query parameter, because the Cache API keys by URL only and one
// workspace's copy must never answer another's. Cleared on sign-out and on a
// 401 (AuthContext), so it doesn't outlive the session, and it belongs to ONE
// account (#397): a live /api/users/me naming another one drops it first.
//
// OFF by default (#398): a full dump of the infrastructure must not land in
// every browser someone signs in from. The account switches it on for THIS
// device in Settings → Offline; the choice lives here, never on the account,
// so turning it on at home doesn't turn it on at the next computer.
//
// Cache Storage exists only in a secure context (HTTPS or localhost) — the
// same condition as the PWA itself; elsewhere every function is a no-op.

import { useSyncExternalStore } from "react";

const CACHE_NAME = "ipmaze-api-v1";
const SCOPE_PARAM = "__ipmaze_scope";

// What the copy never holds: credentials lists, MFA state, passkeys,
// what deleting the account would take, the full export.
const NEVER = [/^\/api\/token-limits/, /^\/api\/users\/me\/(api-tokens|mfa|passkeys|deletion)/, /^\/api\/tenants\/[^/]+\/tokens/, /^\/api\/export/, /^\/api\/metrics/];

const available = () => typeof caches !== "undefined";

export function isCacheable(method: string | undefined, url: URL): boolean {
  return (
    available() &&
    (method ?? "GET").toUpperCase() === "GET" &&
    url.pathname.startsWith("/api/") &&
    !NEVER.some((re) => re.test(url.pathname))
  );
}

/** A proxy in front of a stopped IPMaze answers with one of these. */
export const isUpstreamDown = (status: number) => status === 502 || status === 503 || status === 504;

function keyOf(url: URL, scope: string | null | undefined): string {
  const k = new URL(url);
  k.searchParams.set(SCOPE_PARAM, scope || "personal");
  return k.toString();
}

// The last live /api/users/me (#537). It says WHOSE copy this is, so it can't
// be saved like the rest: on a load no account is known until it is read, and
// it may name another account than the copy's owner (#397). It waits here
// until `adoptCopy` / `setOfflineCopy` say it may be kept. Without it a reload
// offline has no account, and ends on the login page.
const ME = "/api/users/me";
let lastMe: { key: string; copy: Response } | null = null;

async function saveMe(): Promise<void> {
  if (!lastMe || !copyOn()) return;
  try {
    await (await caches.open(CACHE_NAME)).put(lastMe.key, lastMe.copy.clone());
  } catch {
    // Best-effort, like `remember`.
  }
}

// The responses that carry Wi-Fi passwords, and the vault that opens them.
const WIFI_SECRETS = /^\/api\/(wifis|wifi-vault)(\/|$)/;

// How many times each scope's Wi-Fi passwords were swapped here. `apiFetch`
// takes it before a request: an answer asked for before a swap may still hold
// the old passwords, and is not saved after it.
const swaps = new Map<string, number>();
export const wifiSwaps = (scope: string | null | undefined): number => swaps.get(scope || "personal") ?? 0;

/** The passwords of `scope` were just encrypted, re-encrypted or cleared
 *  (#544): what the copy holds of them goes NOW, not at the next fill, which is
 *  made due (within a minute) so the Wi-Fis can be read offline again. Only
 *  this browser's copy: another one keeps its own until its next fill. */
export async function forgetWifiSecrets(scope: string | null): Promise<void> {
  swaps.set(scope || "personal", wifiSwaps(scope) + 1);
  if (!available()) return;
  try {
    await Promise.all(writes);
    if (!(await caches.has(CACHE_NAME))) return;
    const cache = await caches.open(CACHE_NAME);
    let gone = 0;
    for (const req of await cache.keys()) {
      const url = new URL(req.url);
      if (url.searchParams.get(SCOPE_PARAM) !== (scope || "personal") || !WIFI_SECRETS.test(url.pathname)) continue;
      if (await cache.delete(req)) gone++;
    }
    // A fill in progress may already have counted them as saved.
    misses += gone;
    const last = await readFill(scope);
    if (gone && last) await saveFill(scope, { ...last, triedAt: 0, missing: last.missing + gone });
  } catch {
    // The copy can't be edited: better none than one with the old passwords.
    await forgetAll();
  }
}

/** This person sees other sites of `scope` than when the copy was filled
 *  (#742): what it holds of that workspace goes, the rest stays. */
export async function forgetScope(scope: string | null): Promise<void> {
  if (!available()) return;
  try {
    await Promise.all(writes);
    const cache = await caches.open(CACHE_NAME);
    for (const req of await cache.keys())
      // `/me` is saved under the personal key, and says whose copy it is.
      if (new URL(req.url).searchParams.get(SCOPE_PARAM) === (scope || "personal") && new URL(req.url).pathname !== ME)
        await cache.delete(req);
    setFill(scope, { record: null });
  } catch {
    // The copy can't be edited: better none than one with too much in it.
    await forgetAll();
  }
}

/** Save `copy` — a clone the caller took BEFORE reading the body. Only while
 *  the signed-in account has the copy on for this device. `asked` is
 *  `wifiSwaps(scope)` as it was when the request left. */
export async function remember(url: URL, scope: string | null | undefined, copy: Response, asked: number): Promise<void> {
  if (url.pathname === ME) {
    lastMe = { key: keyOf(url, scope), copy };
    return;
  }
  if (!copyOn()) return;
  if (asked !== wifiSwaps(scope) && WIFI_SECRETS.test(url.pathname)) {
    misses++;
    return;
  }
  const write = caches
    .open(CACHE_NAME)
    .then((c) => c.put(keyOf(url, scope), copy))
    // Quota, private mode, a body cut short: the page doesn't care, the fill
    // does (`copyMisses`).
    .catch(() => {
      misses++;
    })
    .finally(() => writes.delete(write));
  writes.add(write);
  await write;
}

/** Save each row of a list response under its single-row query URL (e.g.
 *  `/api/hosts/overview?host_id=<id>`), so offline reads don't ask twice
 *  (#755). */
export async function rememberRows<T>(
  path: string,
  param: string,
  rows: readonly T[],
  getId: (row: T) => string,
  scope: string | null | undefined,
  asked: number,
): Promise<void> {
  if (!copyOn() || rows.length === 0) return;
  if (asked !== wifiSwaps(scope) && WIFI_SECRETS.test(path)) {
    misses += rows.length;
    return;
  }
  const date = new Date().toUTCString();
  const write = caches
    .open(CACHE_NAME)
    .then(async (cache) => {
      for (const row of rows) {
        const url = new URL(path, window.location.origin);
        url.searchParams.set(param, getId(row));
        await cache.put(keyOf(url, scope), Response.json([row], { headers: { date } }));
      }
    })
    .catch(() => {
      misses++;
    })
    .finally(() => writes.delete(write));
  writes.add(write);
  await write;
}

// Responses that did not make it into the copy since the page loaded: a write
// that failed, or an answer that came FROM the copy.
let misses = 0;
const writes = new Set<Promise<void>>();

/** The count of misses, once every write in progress has ended. */
export async function copyMisses(): Promise<number> {
  await Promise.all(writes);
  return misses;
}

/** Before sign-in is known (a load with IPMaze down) there is no account yet:
 *  a copy exists only for its owner, so its existence is enough. */
export async function recall(url: URL, scope: string | null | undefined): Promise<Response | undefined> {
  if (readOwner() === null) return undefined;
  try {
    return await (await caches.open(CACHE_NAME)).match(keyOf(url, scope));
  } catch {
    return undefined;
  }
}

// How complete the copy of a workspace is (offlinePrefetch.ts writes it,
// Settings → Offline shows it). It is kept INSIDE the copy (#537): the browser
// may delete the Cache Storage on its own, and a record that outlived it would
// say "saved" about nothing.
export type FillRecord = {
  /** The last time every response landed; null: never yet. */
  savedAt: number | null;
  /** The last fill that ran to its end, whole or not; 0: none yet. */
  triedAt: number;
  /** Responses that fill could not read or save. */
  missing: number;
  /** Consecutive failed or incomplete fills, for retry backoff (#755). */
  failures?: number;
  /** `limitKey` of the access it was filled with (#742). */
  sees?: string;
};
export type FillState = { record: FillRecord | null; progress: { done: number; total: number } | null };

const NO_FILL: FillState = { record: null, progress: null };
const fills = new Map<string, FillState>();
const fillListeners = new Set<() => void>();
const fillKey = (scope: string | null) => keyOf(new URL("/__ipmaze_fill", window.location.origin), scope);

function setFill(scope: string | null, next: Partial<FillState>) {
  const k = scope || "personal";
  fills.set(k, { ...(fills.get(k) ?? NO_FILL), ...next });
  fillListeners.forEach((l) => l());
}

export async function readFill(scope: string | null): Promise<FillRecord | null> {
  let record: FillRecord | null = null;
  try {
    const saved = await (await caches.open(CACHE_NAME)).match(fillKey(scope));
    if (saved) record = (await saved.json()) as FillRecord;
  } catch {
    /* no copy, or an unreadable one: it is filled again */
  }
  // With no space left the record can't be saved either: this tab still
  // knows the last fill failed, and doesn't start over every minute.
  const known = fills.get(scope || "personal")?.record;
  if (!record && known && known.missing > 0) record = known;
  setFill(scope, { record });
  return record;
}

export async function saveFill(scope: string | null, record: FillRecord): Promise<void> {
  if (!copyOn()) return;
  setFill(scope, { record });
  try {
    await (await caches.open(CACHE_NAME)).put(fillKey(scope), Response.json(record));
  } catch {
    /* no space: `readFill` falls back on what this tab knows */
  }
}

export const setFillProgress = (scope: string | null, progress: FillState["progress"]) => setFill(scope, { progress });

export function useFillState(scope: string | null): FillState {
  return useSyncExternalStore(
    (l) => {
      fillListeners.add(l);
      return () => fillListeners.delete(l);
    },
    () => fills.get(scope || "personal") ?? NO_FILL,
  );
}

// Where versions before #537 kept the time of the last fill: only removed.
const OLD_FILLED_PREFIX = "ipmaze.offline.filledAt.";

// The account that switched the copy on for this device (#397, #398). A key
// of its own, not part of the cache key: another account must find nothing,
// not a different shelf. It outlives a sign-out (the copy doesn't), so the
// owner's next sign-in here fills it again.
const OWNER_KEY = "ipmaze.offline.owner";

function readOwner(): string | null {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
}

// The signed-in account, as AuthContext last saw it.
let account: string | null = null;
export const signedInAccount = () => account;

const copyOn = () => available() && account !== null && readOwner() === account;

/** The browser can keep a copy at all: a secure context (HTTPS, localhost). */
export const offlineCopySupported = available;

/** `userId` is signed in (null: nobody is). A copy saved for anyone else —
 *  or for nobody, from before #398 — is deleted before anything can be read
 *  from it. A copy answered while offline is the owner's own `/me`, so it
 *  never trips this. */
export async function adoptCopy(userId: string | null): Promise<void> {
  account = userId;
  if (userId === null) lastMe = null;
  emitCopy();
  if (userId !== null && readOwner() !== userId) await forgetAll();
  await saveMe();
}

/** Settings → Offline: on keeps a copy for the signed-in account on this
 *  device; off deletes it. */
export async function setOfflineCopy(on: boolean): Promise<void> {
  try {
    if (on && account !== null) localStorage.setItem(OWNER_KEY, account);
    else localStorage.removeItem(OWNER_KEY);
  } catch {
    /* storage unavailable: nothing is kept */
  }
  if (!copyOn()) await forgetAll();
  // Ask the browser not to delete it when it runs short of space (#537). Only
  // here, on the user's own click: Firefox answers with a permission prompt.
  // Refused, the copy works the same and is filled again if it goes.
  else void navigator.storage?.persist?.().catch(() => undefined);
  await saveMe();
  emitCopy();
}

const copyListeners = new Set<() => void>();
const emitCopy = () => copyListeners.forEach((l) => l());

/** Whether the signed-in account keeps a copy on this device. */
export function useOfflineCopyOn(): boolean {
  return useSyncExternalStore(
    (l) => {
      copyListeners.add(l);
      return () => copyListeners.delete(l);
    },
    copyOn,
  );
}

export async function forgetAll(): Promise<void> {
  status = { offline: false, savedAt: null };
  emit();
  fills.clear();
  fillListeners.forEach((l) => l());
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(OLD_FILLED_PREFIX)) localStorage.removeItem(k);
  } catch {
    /* storage unavailable */
  }
  if (!available()) return;
  try {
    await caches.delete(CACHE_NAME);
  } catch {
    /* nothing to clear */
  }
}

// ---- "showing the saved copy" state, for the banner ----------------------

type OfflineStatus = { offline: boolean; savedAt: number | null };
let status: OfflineStatus = { offline: false, savedAt: null };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** A response came from the copy: remember the oldest save time shown. */
export function markServedFromCopy(res: Response) {
  misses++;
  const date = Date.parse(res.headers.get("date") ?? "");
  const savedAt = Number.isNaN(date) ? status.savedAt : Math.min(status.savedAt ?? date, date);
  if (status.offline && savedAt === status.savedAt) return;
  status = { offline: true, savedAt };
  emit();
}

/** A live answer arrived: IPMaze is reachable again. */
export function markLive() {
  if (!status.offline) return;
  status = { offline: false, savedAt: null };
  emit();
}

export const isShowingCopy = () => status.offline;

export function useOfflineStatus(): OfflineStatus {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => status,
  );
}
