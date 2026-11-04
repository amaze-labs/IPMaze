import i18n from "@/i18n";

import { isCacheable, isUpstreamDown, markLive, markServedFromCopy, recall, remember } from "./offlineCache";

// Active tenant scope for the whole SPA. `null` means "Personal" scope
// (no header sent — the backend falls back to personal, tenant_id IS NULL).
// Owned by TenantContext, which is the single writer via setActiveTenantId;
// apiFetch reads it on every request so a scope switch instantly applies to
// all subsequent calls without threading the id through every call site.
let activeTenantId: string | null = null;

export function setActiveTenantId(id: string | null) {
  activeTenantId = id;
}

export class ApiError extends Error {
  status: number;
  detail?: unknown;

  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

// FastAPI's generic answer for a unique-constraint violation (main.py's
// IntegrityError handler). It names no field, so a form can swap in its
// own sentence through `conflict`. Every other 409 is a message the backend
// wrote for that case (an IP collision, a port already connected) and is
// shown as is.
const INTEGRITY_DETAIL = "Database integrity violation";

/**
 * One message for a failed mutation, for a form's error line.
 *
 * - 422 with a validation `detail[]`: `field: msg` per entry, joined.
 * - 409 from the generic integrity handler: `opts.conflict` when given
 *   (a duplicate name the backend can't name).
 * - any other `ApiError`: the backend's `detail` string, or the
 *   status-based fallback `apiFetch` already put in `message`.
 */
export function formatApiError(err: unknown, opts: { conflict?: string } = {}): string {
  if (err instanceof ApiError) {
    if (err.status === 422 && typeof err.detail === "object" && err.detail !== null) {
      const items = (err.detail as { detail?: unknown }).detail;
      if (Array.isArray(items)) {
        return items
          .map((d: { loc?: unknown; msg?: string }) => {
            const loc = Array.isArray(d.loc) ? d.loc[d.loc.length - 1] : "field";
            return `${String(loc)}: ${d.msg}`;
          })
          .join("  ·  ");
      }
    }
    if (err.status === 409 && opts.conflict && err.message.startsWith(INTEGRITY_DETAIL)) {
      return opts.conflict;
    }
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return i18n.t("layout:errors.unknown");
}

// Narrowing helper: returns `detail.detail` only when the JSON body is a
// plain object with a string `detail` field. Replaces a pair of `as any`
// casts that bypassed the `unknown` typing on the parsed body.
function extractDetailString(detail: unknown): string | null {
  if (typeof detail !== "object" || detail === null) return null;
  const candidate = (detail as Record<string, unknown>).detail;
  return typeof candidate === "string" ? candidate : null;
}

type FetchOpts = Omit<RequestInit, "body"> & {
  json?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  // `true` for endpoints that don't require auth (e.g. /api/auth/config,
  // /api/version). Without this flag a 401 from any request fires
  // `ipmaze:unauthorized`, which clears the user out of AuthContext —
  // not what we want when the SPA is just probing public metadata
  // before the user has even logged in.
  skipAuthEvent?: boolean;
  // Per-call scope override. When the property is PRESENT it wins over the
  // module-level activeTenantId: a string sets `X-Tenant-ID`, `null` omits
  // the header (forces Personal scope). When ABSENT, the active tenant
  // applies. Lets backup/restore target a specific scope regardless of the
  // workspace the user is currently viewing.
  tenant?: string | null;
  // The body as text instead of JSON (a generated file, e.g. an inventory).
  text?: boolean;
};

export async function apiFetch<T>(path: string, opts: FetchOpts = {}): Promise<T> {
  const url = new URL(path, window.location.origin);
  if (opts.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
  }

  const headers = new Headers(opts.headers);
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(opts.json);
  }

  // Scope the request. A per-call `tenant` override (when the property is
  // present) wins over the module-level active tenant; otherwise fall back
  // to the active scope. Either way the header is omitted for Personal scope
  // so the backend keeps its personal-scope behaviour.
  const scope = "tenant" in opts ? opts.tenant : activeTenantId;
  if (scope) headers.set("X-Tenant-ID", scope);

  // Network first, then the copy saved on this device (#331, offlineCache.ts).
  const cacheable = isCacheable(opts.method, url);
  const fromCopy = async () => {
    const saved = cacheable ? await recall(url, scope) : undefined;
    if (saved) markServedFromCopy(saved);
    return saved;
  };
  let res: Response;
  try {
    res = await fetch(url, {
      ...opts,
      headers,
      body,
      credentials: "include",
    });
  } catch (err) {
    const saved = await fromCopy();
    if (!saved) {
      const write = (opts.method ?? "GET").toUpperCase() !== "GET";
      throw new ApiError(0, i18n.t(write ? "common:errors.unreachableWrite" : "common:errors.unreachable"), err);
    }
    return readBody<T>(saved, opts);
  }
  if (isUpstreamDown(res.status)) {
    const saved = await fromCopy();
    if (saved) return readBody<T>(saved, opts);
  } else {
    markLive();
    if (cacheable && res.ok) void remember(url, scope, res.clone());
  }

  if (res.status === 401) {
    if (!opts.skipAuthEvent) {
      window.dispatchEvent(new CustomEvent("ipmaze:unauthorized"));
    }
    // Surface the backend's `detail` when there is one — the MFA login
    // step needs to tell "Invalid code" from "MFA challenge expired".
    let detail: unknown;
    try {
      detail = await res.json();
    } catch {
      // ignore parse errors
    }
    throw new ApiError(401, extractDetailString(detail) ?? i18n.t("layout:errors.unauthorized"), detail);
  }

  if (!res.ok) {
    let detail: unknown;
    try {
      detail = await res.json();
    } catch {
      // ignore parse errors
    }
    // FastAPI's standard error shape is `{ "detail": "<string>" }` for
    // HTTPException and `{ "detail": [{...}, ...] }` for validation
    // errors. Pull out the string form when present; anything else
    // (array, missing, non-object) falls through to the generic
    // status-based message.
    const detailMsg = extractDetailString(detail) ?? i18n.t("layout:errors.requestFailed", { status: res.status });
    throw new ApiError(res.status, detailMsg, detail);
  }

  return readBody<T>(res, opts);
}

function readBody<T>(res: Response, opts: FetchOpts): Promise<T> {
  if (res.status === 204) return Promise.resolve(undefined as T);
  return opts.text ? (res.text() as Promise<T>) : res.json();
}
