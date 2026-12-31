import i18n, { locale } from "@/i18n";

import { isCacheable, isUpstreamDown, markLive, markServedFromCopy, recall, remember, signedInAccount, wifiSwaps } from "./offlineCache";

// Active tenant scope for the whole SPA. `null` means no header sent, which
// is "Personal" scope (tenant_id IS NULL) — or, for an account without a
// personal workspace (#735), no scope at all: a scoped call is then a 409.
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
  /** The API's stable error code (#332), when the body carries one. */
  code?: string;
  params?: Record<string, unknown>;

  constructor(status: number, message: string, detail?: unknown, code?: string, params?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.detail = detail;
    this.code = code;
    this.params = params;
  }
}

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * The API's error code said in the user's language (#332): `errors:<code>`
 * with its params, or null for a code the catalog doesn't know (a newer
 * server) — the caller then shows the API's English `detail`. The password
 * policy is the one code whose sentence is its list of rules.
 */
function translateErrorCode(code: unknown, params: unknown): string | null {
  // English is the API's own `detail`, word for word: nothing to rebuild.
  if (typeof code !== "string" || locale() === "en") return null;
  const key = `errors:${code}`;
  if (!i18n.exists(key)) return null;
  const p = asRecord(params);
  if (code === "password_policy" && Array.isArray(p.violations)) {
    const rules = p.violations
      .map((v) => translateErrorCode(asRecord(v).code, asRecord(v).params))
      .filter((r): r is string => !!r);
    if (rules.length) return rules.join(". ");
  }
  // A list (`allowed`, `modes`…) reads in the language's own way —
  // "physical o virtual" — not as i18next's bare `physical,virtual` (#333).
  const lists = new Intl.ListFormat(locale(), { type: "disjunction" });
  const values = Object.fromEntries(
    Object.entries(p).map(([k, v]) => [k, Array.isArray(v) ? lists.format(v.map(String)) : v]),
  );
  // An import error's row (#334): the API's `label` is English, `row` its
  // parts — say it in the user's language; an unknown kind keeps `label`.
  const row = asRecord(p.row);
  const rowKey = `common:importRow.${String(row.kind)}`;
  if (i18n.exists(rowKey)) {
    const name = row.name ?? i18n.t("common:importRow.unnamed");
    values.label = i18n.t(rowKey as never, { name, index: row.index } as never) as unknown as string;
  }
  // Dynamic key: checked by `exists` above, not by the type system.
  return i18n.t(key as never, values as never) as unknown as string;
}

type ValidationEntry = { loc?: unknown; msg?: string; type?: unknown; ctx?: unknown };

/** The entries of a 422 validation answer, or null for any other error. */
function validationEntries(err: unknown): ValidationEntry[] | null {
  if (!(err instanceof ApiError) || err.status !== 422) return null;
  const items = asRecord(err.detail).detail;
  return Array.isArray(items) ? items : null;
}

const entryField = (d: ValidationEntry) => (Array.isArray(d.loc) ? d.loc[d.loc.length - 1] : "field");

// Each entry's `type` is a code too (ours or pydantic's); in English
// pydantic's own `msg` stays, word for word.
const entryMessage = (d: ValidationEntry) => translateErrorCode(d.type, d.ctx) || d.msg;

/**
 * What a failed save says about ONE field, for a form that draws it under
 * that field; null when it says nothing. `only`: there is no other error in
 * the answer, so the toast has nothing to add.
 */
export function apiFieldError(err: unknown, field: string): { message: string; only: boolean } | null {
  const entries = validationEntries(err) ?? [];
  const mine = entries.filter((d) => entryField(d) === field);
  if (!mine.length) return null;
  return { message: mine.map(entryMessage).join("  ·  "), only: mine.length === entries.length };
}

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
    const entries = validationEntries(err);
    if (entries) return entries.map((d) => `${String(entryField(d))}: ${entryMessage(d)}`).join("  ·  ");
    if (err.status === 409 && opts.conflict && err.code === "integrity_violation") {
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
  if (typeof candidate === "string") return candidate;
  // The password policy's body: {message, errors: [...]} — its rules are
  // the message.
  const errors = asRecord(candidate).errors;
  return Array.isArray(errors) && errors.length ? errors.map(String).join(". ") : null;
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
  // `true` when the answer carries a new session cookie for a session that
  // goes on (adding a passkey, turning two-factor on), not for a sign-in.
  replacesSession?: boolean;
  // Per-call scope override. When the property is PRESENT it wins over the
  // module-level activeTenantId: a string sets `X-Tenant-ID`, `null` omits
  // the header (forces Personal scope). When ABSENT, the active tenant
  // applies. Lets backup/restore target a specific scope regardless of the
  // workspace the user is currently viewing.
  tenant?: string | null;
  // The body as text instead of JSON (a generated file, e.g. an inventory).
  text?: boolean;
};

// Held by the tab that is replacing the session, until the new cookie is here.
const SESSION_LOCK = "ipmaze.session-replacement";

/** Takes the lock and returns what releases it. Goes on without it after 10 s,
 *  and at once over plain http, where the browser has no locks. */
function takeSessionLock(mode: LockMode): Promise<() => void> {
  return new Promise((taken) => {
    const without = () => taken(() => {});
    if (!navigator.locks) return without();
    const held = () => new Promise<void>((release) => taken(release));
    navigator.locks
      .request(SESSION_LOCK, { mode, signal: AbortSignal.timeout(10_000) }, held)
      .catch(without);
  });
}

async function isSessionRevoked(res: Response): Promise<boolean> {
  if (res.status !== 401) return false;
  return asRecord(await res.clone().json().catch(() => null)).code === "session_revoked";
}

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
  const asked = wifiSwaps(scope);
  const fromCopy = async () => {
    const saved = cacheable ? await recall(url, scope) : undefined;
    if (saved) markServedFromCopy(saved);
    return saved;
  };
  const send = async () => {
    const release = opts.replacesSession ? await takeSessionLock("exclusive") : undefined;
    try {
      return await fetch(url, { ...opts, headers, body, credentials: "include" });
    } finally {
      release?.();
    }
  };
  const account = signedInAccount();
  let res: Response;
  try {
    res = await send();
    // The session may have been replaced while this was on its way with the old
    // cookie. The API refuses it before it does what it asks, so it is sent
    // again, once, unless this tab signed out or changed account meanwhile.
    if (!opts.skipAuthEvent && (await isSessionRevoked(res))) {
      // Released at once: a slow second answer must not hold up a replacement.
      (await takeSessionLock("shared"))();
      if (signedInAccount() === account) res = await send();
    }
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
    if (cacheable && res.ok) void remember(url, scope, res.clone(), asked);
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
    const body = asRecord(detail);
    throw new ApiError(
      401,
      translateErrorCode(body.code, body.params) ?? extractDetailString(detail) ?? i18n.t("layout:errors.unauthorized"),
      detail,
      typeof body.code === "string" ? body.code : undefined,
      asRecord(body.params),
    );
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
    // #332: the code in the user's language first, the English `detail` for
    // a code the catalog doesn't know.
    const body = asRecord(detail);
    // The active workspace started requiring two-factor this account lacks
    // (#414): TenantContext moves the scope out of it.
    if (body.code === "workspace_mfa_required") {
      window.dispatchEvent(new CustomEvent("ipmaze:workspace-mfa-required"));
    }
    // The day came with the app open (#681): AuthContext reads the account
    // again, TenantContext the workspaces.
    if (body.code === "account_suspended") {
      window.dispatchEvent(new CustomEvent("ipmaze:account-suspended"));
    }
    // The workspace asked for isn't this account's any more (#735): the tenant
    // was deleted or left, or Personal was removed in another tab.
    if (body.code === "personal_workspace_missing" || body.code === "not_a_member") {
      window.dispatchEvent(new CustomEvent("ipmaze:workspace-gone"));
    }
    // Kept to other sites than this tab knows (#742).
    if (body.code === "site_access_route" || body.code === "wifi_passwords_hidden") {
      window.dispatchEvent(new CustomEvent("ipmaze:access-changed"));
    }
    if (body.code === "workspace_closing") {
      window.dispatchEvent(new CustomEvent("ipmaze:workspace-closing"));
    }
    const detailMsg =
      translateErrorCode(body.code, body.params) ??
      extractDetailString(detail) ??
      i18n.t("layout:errors.requestFailed", { status: res.status });
    throw new ApiError(res.status, detailMsg, detail, typeof body.code === "string" ? body.code : undefined, asRecord(body.params));
  }

  return readBody<T>(res, opts);
}

function readBody<T>(res: Response, opts: FetchOpts): Promise<T> {
  if (res.status === 204) return Promise.resolve(undefined as T);
  return opts.text ? (res.text() as Promise<T>) : res.json();
}
