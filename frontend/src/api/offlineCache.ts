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

// What the copy never holds: credentials lists, MFA state, the full export.
const NEVER = [/^\/api\/users\/me\/(api-tokens|mfa)/, /^\/api\/tenants\/[^/]+\/tokens/, /^\/api\/export/, /^\/api\/metrics/];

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

/** Save `copy` — a clone the caller took BEFORE reading the body. Only while
 *  the signed-in account has the copy on for this device. */
export async function remember(url: URL, scope: string | null | undefined, copy: Response): Promise<void> {
  if (url.pathname === ME) {
    lastMe = { key: keyOf(url, scope), copy };
    return;
  }
  if (!copyOn()) return;
  try {
    await (await caches.open(CACHE_NAME)).put(keyOf(url, scope), copy);
  } catch {
    // Quota, private mode, a body already read: the copy is best-effort.
  }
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

// When the whole workspace was last saved, per scope (offlinePrefetch.ts):
// kept across reloads so a reload doesn't refill it, dropped with the copy.
const FILLED_PREFIX = "ipmaze.offline.filledAt.";

export function filledAt(scope: string | null): number {
  try {
    return Number(localStorage.getItem(FILLED_PREFIX + (scope || "personal"))) || 0;
  } catch {
    return 0;
  }
}

export function setFilledAt(scope: string | null, at: number) {
  try {
    localStorage.setItem(FILLED_PREFIX + (scope || "personal"), String(at));
  } catch {
    /* storage unavailable: it refills on the next load */
  }
}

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
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(FILLED_PREFIX)) localStorage.removeItem(k);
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
