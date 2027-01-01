import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  ReactNode,
} from "react";
import { toast } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";

import i18n from "@/i18n";
import { setActiveTenantId } from "@/api/client";
import { ERROR_TOAST_MS } from "@/lib/mutationErrors";
import { TenantWithRole, TenantRole } from "@/api/schemas";
import { listTenants } from "@/api/endpoints/tenants";
import { useAuth } from "@/auth/AuthContext";
import { FullPageSpinner } from "@/components/common/FullPageSpinner";
import { limitKey } from "@/lib/siteLimit";
import { takeJoinedTenant } from "@/lib/inviteResume";

// Initial scope on login/reload is the server-side `user.default_tenant_id`
// (null = Personal, if there is one), validated against the live membership list. This used to
// be persisted per-browser in localStorage; the per-user server default now
// owns that decision, so there's no client-side persistence — switching scope
// mid-session via the switcher is intentionally not remembered across reloads.
//
// #735: a personal workspace is optional (`user.personal_workspace`, decided by
// the backend). Without one, every fallback lands in the default tenant, else
// in the first open one; with neither the scope is null and means NOTHING — the
// API refuses it. `ProtectedRoute` then shows a page of its own instead of the
// app, so no scoped call is ever sent.

type TenantState = {
  tenants: TenantWithRole[];
  // null === Personal scope (no X-Tenant-ID header); without a personal
  // workspace, no workspace at all — never the case inside the app.
  activeTenantId: string | null;
  activeRole: TenantRole | null;
  // The account has a personal workspace (#735).
  hasPersonal: boolean;
  // No personal workspace, and every tenant asks for the two-factor this
  // account doesn't have (#414): nothing can be opened.
  lockedOut: boolean;
  // The tenants couldn't be read since the sign-in: an empty `tenants` says
  // nothing.
  loadFailed: boolean;
  // True when the current scope permits mutations: Personal (role null) and
  // tenant admin/manager can write; tenant viewer is read-only, and everyone
  // in a workspace about to be deleted (`read_only`, #681). Mirrors the
  // backend's `ctx_can_write` — the server still enforces 403, this only
  // drives the UI affordances.
  canWrite: boolean;
  isLoading: boolean;
  refreshTenants: () => Promise<void>;
  setActiveTenant: (id: string | null) => void;
  // Into a workspace that was just created, joined or opened (#735).
  enterWorkspace: (id: string | null) => Promise<void>;
};

const TenantContext = createContext<TenantState | null>(null);

export function TenantProvider({ children }: { children: ReactNode }) {
  const { user, isLoading: authLoading, refresh } = useAuth();
  const queryClient = useQueryClient();
  // Its workspaces are closed to it too (#681): there is nothing to load.
  const suspended = user?.suspended ?? false;

  // Freshest `user` for reads inside stable callbacks (loadAndReconcile).
  // Assigned during render so it's current before any effect fires.
  const userRef = useRef(user);
  userRef.current = user;

  const [tenants, setTenants] = useState<TenantWithRole[]>([]);
  // Mirror of `tenants` that updates synchronously. setActiveTenant /
  // refreshTenants need the freshest list the instant after a fetch, before
  // React commits the state update — e.g. switching into a tenant the user
  // JUST created. Reading the `tenants` state closure there would be stale
  // and collapse the brand-new tenant to Personal.
  const tenantsRef = useRef<TenantWithRole[]>([]);
  const commitTenants = useCallback((list: TenantWithRole[]) => {
    tenantsRef.current = list;
    setTenants(list);
  }, []);
  const [activeTenantId, setActiveTenantIdState] = useState<string | null>(null);
  // The scope as of the last move, before React commits it.
  const scopeRef = useRef<string | null>(null);
  const [activeRole, setActiveRole] = useState<TenantRole | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // Gate the first render of children until we've reconciled the persisted
  // tenant against the live list and pushed it into the API client — so the
  // very first resource fetch already carries the right scope.
  const [reconciled, setReconciled] = useState(false);

  // Push a scope into the API client + local state. Returns the RESOLVED id
  // (a stale/unknown id collapses to Personal, or without one to the default
  // tenant, then the first — read via the ref so this stays stable). Does NOT
  // touch the queries — shared by the initial reconcile (nothing fetched yet)
  // and by the moves below (`reloadFor` on top).
  const applyScope = useCallback(
    (id: string | null, list: TenantWithRole[]): string | null => {
      const me = userRef.current;
      // A workspace that requires two-factor this account lacks (#414) is
      // never the scope: every call there would answer 403.
      const open = list.filter((t) => !t.mfa_blocked);
      const find = (wanted: string | null | undefined) => (wanted ? open.find((t) => t.id === wanted) : undefined);
      const match =
        find(id) ??
        (me?.personal_workspace === false ? (find(me.default_tenant_id) ?? open[0]) : undefined) ??
        null;
      const resolvedId = match ? match.id : null;
      scopeRef.current = resolvedId;
      setActiveTenantId(resolvedId); // api/client holder → header on next call
      setActiveTenantIdState(resolvedId);
      setActiveRole(match ? match.role : null);
      return resolvedId;
    },
    [],
  );

  // The query keys carry no scope, so after a move everything cached is the
  // previous workspace's. Reset, not invalidated (#539): an invalidation keeps
  // the old rows on screen until the new ones land, and a first load still in
  // flight — asked for the OLD scope — is not asked again: its answer became
  // the new workspace's page. With no workspace left (#735) nothing may be
  // asked again: the cache is only emptied.
  const reloadFor = useCallback(
    (previous: string | null) => {
      if (scopeRef.current === null && userRef.current?.personal_workspace === false) queryClient.clear();
      else if (scopeRef.current !== previous) void queryClient.resetQueries();
      else void queryClient.invalidateQueries();
    },
    [queryClient],
  );

  const loadAndReconcile = useCallback(async () => {
    setIsLoading(true);
    // Taken before the load: a failed load must not leave the stash for
    // the next reconcile (a later login would jump into that workspace).
    const joinedId = takeJoinedTenant();
    try {
      const list = await listTenants();
      commitTenants(list);
      setLoadFailed(false);
      // Authoritative initial scope = the user's server-side default
      // (null = Personal). applyScope validates it against the live list, so
      // a default pointing at a tenant the user is no longer a member of
      // collapses to the fallback.
      //
      // Read the default via the ref so this callback stays stable: it must
      // only run on login (user.id change), NOT every time the user edits
      // their default in Settings — that would flash the reconcile spinner
      // and switch scope mid-session.
      //
      // An account just created through an invitation link starts in the
      // workspace it joined (#304): the link page stashes it before the
      // session appears, and only this reconcile — which runs after the
      // membership exists — can apply it without being overwritten.
      // An app opened on a workspace's settings page (#510: a reload, a
      // link) starts in that workspace, before any page fetches: the page
      // and the sidebar always show one workspace.
      const pageId = window.location.pathname.match(/^\/workspaces\/([^/]+)/)?.[1] ?? null;
      // `/workspaces/personal` (#740) is Personal's page: not a tenant id.
      const initialId =
        joinedId ?? (pageId === "personal" ? null : (pageId ?? userRef.current?.default_tenant_id ?? null));
      applyScope(initialId, list);
    } catch {
      // Transient failure → behave as Personal so the app stays usable;
      // without one (#735) `ProtectedRoute` offers to try again.
      setLoadFailed(true);
      commitTenants([]);
      applyScope(null, []);
    } finally {
      setIsLoading(false);
      setReconciled(true);
    }
  }, [applyScope, commitTenants]);

  // React to auth identity changes (login / logout / user switch).
  useEffect(() => {
    // While the auth refresh is still in flight, `user` is transiently null
    // even though a valid session cookie may exist. Doing ANYTHING here in
    // that window (especially clearing the persisted tenant) would drop the
    // saved selection on every reload. Wait for auth to settle first.
    if (authLoading) return;

    if (!user || suspended) {
      // Genuinely logged out, or suspended → reset to Personal.
      scopeRef.current = null;
      setActiveTenantId(null);
      setActiveTenantIdState(null);
      setActiveRole(null);
      commitTenants([]);
      setIsLoading(false);
      setLoadFailed(false);
      // Nothing to reconcile; let the login UI render. A suspended account
      // is held back again the moment its deletion is cancelled.
      setReconciled(!suspended);
      return;
    }
    setReconciled(false);
    loadAndReconcile();
    // user.id is the identity that matters; loadAndReconcile is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, user?.id, suspended, loadAndReconcile]);

  const refreshTenants = useCallback(async () => {
    try {
      const list = await listTenants();
      const before = tenantsRef.current;
      commitTenants(list);
      setLoadFailed(false);
      // If the active tenant disappeared, scope just flipped (see `applyScope`)
      // — every cached list is now wrong-scope.
      // The scope as it is NOW: a switch made while the list was loading stays.
      const previous = scopeRef.current;
      if (applyScope(previous, list) !== previous) reloadFor(previous);
      // Kept to other sites than before (#742): what is on screen may not be
      // theirs to see any more.
      else if (limitKey(before.find((w) => w.id === previous)?.sites) !== limitKey(list.find((w) => w.id === previous)?.sites))
        void queryClient.resetQueries();
    } catch {
      /* keep current state on transient failure */
    }
  }, [applyScope, commitTenants, reloadFor, queryClient]);

  // A call in the active workspace answered `workspace_mfa_required` (#414:
  // the admin just turned the policy on, or this account turned two-factor
  // off): reload the list, which moves the scope out, and say why — once.
  // Every query of the page fails at once: one reload, one toast. None when no
  // workspace is left: the page that follows says it.
  const mfaMoving = useRef(false);
  useEffect(() => {
    const onMfaRequired = () => {
      if (mfaMoving.current || activeTenantId === null) return;
      mfaMoving.current = true;
      void refreshTenants().finally(() => {
        mfaMoving.current = false;
        if (scopeRef.current === null && userRef.current?.personal_workspace === false) return;
        toast.danger(i18n.t("errors:workspace_mfa_required"), { timeout: ERROR_TOAST_MS });
      });
    };
    window.addEventListener("ipmaze:workspace-mfa-required", onMfaRequired);
    return () => window.removeEventListener("ipmaze:workspace-mfa-required", onMfaRequired);
  }, [activeTenantId, refreshTenants]);

  // The workspace on screen is not this account's any more (#735): its tenant
  // was deleted, its membership ended, or Personal was removed in another tab.
  // The account first: it says whether there is a Personal to go back to.
  const leaving = useRef(false);
  useEffect(() => {
    const onGone = () => {
      if (leaving.current) return;
      leaving.current = true;
      const previous = scopeRef.current;
      void refresh()
        .then(refreshTenants)
        .finally(() => {
          leaving.current = false;
          // Moved elsewhere: say why, or the next change lands in a workspace
          // nobody chose.
          if (previous !== null && scopeRef.current !== previous)
            toast.danger(i18n.t("errors:not_a_member"), { timeout: ERROR_TOAST_MS });
        });
    };
    window.addEventListener("ipmaze:workspace-gone", onGone);
    return () => window.removeEventListener("ipmaze:workspace-gone", onGone);
  }, [refresh, refreshTenants]);

  // A write was refused because the workspace is about to be deleted (#681):
  // the banner and `canWrite` follow, the write's own toast says why. The same
  // when the access was kept to some sites meanwhile (#742).
  useEffect(() => {
    let reading = false;
    const onClosing = () => {
      if (reading) return;
      reading = true;
      void refreshTenants().finally(() => {
        reading = false;
      });
    };
    window.addEventListener("ipmaze:workspace-closing", onClosing);
    window.addEventListener("ipmaze:access-changed", onClosing);
    return () => {
      window.removeEventListener("ipmaze:workspace-closing", onClosing);
      window.removeEventListener("ipmaze:access-changed", onClosing);
    };
  }, [refreshTenants]);

  const setActiveTenant = useCallback(
    (id: string | null) => {
      // Validate against the freshest list (ref), not the state closure, so
      // a just-created tenant resolves correctly.
      const previous = scopeRef.current;
      applyScope(id, tenantsRef.current);
      reloadFor(previous);
    },
    [applyScope, reloadFor],
  );

  // The account last: joining or converting takes an empty Personal away, and
  // hearing it before the move would show the page of an account with no
  // workspace. The other way round for Personal, which may have been created
  // just now: only the account read again says it is there to go to.
  // None of the three throws: what led here already happened.
  const enterWorkspace = useCallback(
    async (id: string | null) => {
      await refreshTenants();
      if (id !== null) setActiveTenant(id);
      const me = await refresh();
      if (id !== null) return;
      if (me) userRef.current = me;
      setActiveTenant(null);
    },
    [refreshTenants, setActiveTenant, refresh],
  );

  // Personal went away while it was the scope (removed or converted in another
  // tab): move to a tenant. `ProtectedRoute` holds the app back until then.
  const hasPersonal = user?.personal_workspace ?? true;
  const hasOpenTenant = tenants.some((t) => !t.mfa_blocked);
  useEffect(() => {
    if (reconciled && !hasPersonal && activeTenantId === null && hasOpenTenant) setActiveTenant(null);
  }, [reconciled, hasPersonal, activeTenantId, hasOpenTenant, setActiveTenant]);

  // Hold back children (and thus their first queries) until reconciled, to
  // avoid a flash of personal-scope data before switching to the saved tenant.
  if (user && !suspended && !reconciled) {
    return <FullPageSpinner />;
  }

  // Personal scope (activeRole null) is always writable; in a tenant only
  // admin/manager may write, and nobody once it is read-only (#681).
  const canWrite =
    activeRole === null ||
    (activeRole !== "viewer" && !tenants.find((t) => t.id === activeTenantId)?.read_only);
  const lockedOut = !hasPersonal && tenants.length > 0 && !hasOpenTenant;

  return (
    <TenantContext.Provider
      value={{
        tenants,
        activeTenantId,
        activeRole,
        hasPersonal,
        lockedOut,
        loadFailed,
        canWrite,
        isLoading,
        refreshTenants,
        setActiveTenant,
        enterWorkspace,
      }}
    >
      {children}
    </TenantContext.Provider>
  );
}

export function useTenant() {
  const ctx = useContext(TenantContext);
  if (!ctx) throw new Error("useTenant must be used within TenantProvider");
  return ctx;
}
