import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  ReactNode,
} from "react";
import { Spinner } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";

import { setActiveTenantId } from "@/api/client";
import { TenantWithRole, TenantRole } from "@/api/schemas";
import { listTenants } from "@/api/endpoints/tenants";
import { useAuth } from "@/auth/AuthContext";

// localStorage key that survives reloads so the user lands back in the same
// workspace. Validated against the live membership list on every load — a
// stale id (membership revoked) silently falls back to Personal.
const STORAGE_KEY = "ipmaze:activeTenant";

type TenantState = {
  tenants: TenantWithRole[];
  // null === Personal scope (no X-Tenant-ID header).
  activeTenantId: string | null;
  activeRole: TenantRole | null;
  isLoading: boolean;
  refreshTenants: () => Promise<void>;
  setActiveTenant: (id: string | null) => void;
};

const TenantContext = createContext<TenantState | null>(null);

function readPersisted(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writePersisted(id: string | null) {
  try {
    if (id) localStorage.setItem(STORAGE_KEY, id);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private mode / disabled storage — selection just won't persist */
  }
}

export function TenantProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [tenants, setTenants] = useState<TenantWithRole[]>([]);
  const [activeTenantId, setActiveTenantIdState] = useState<string | null>(null);
  const [activeRole, setActiveRole] = useState<TenantRole | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  // Gate the first render of children until we've reconciled the persisted
  // tenant against the live list and pushed it into the API client — so the
  // very first resource fetch already carries the right scope.
  const [reconciled, setReconciled] = useState(false);

  // Push a scope into the API client + local state + persistence. Returns
  // the RESOLVED id (a stale/unknown id collapses to Personal). Does NOT
  // invalidate queries — shared by the initial reconcile (nothing fetched
  // yet) and by setActiveTenant (which invalidates on top).
  const applyScope = useCallback(
    (id: string | null, list: TenantWithRole[]): string | null => {
      const match = id ? list.find((t) => t.id === id) ?? null : null;
      const resolvedId = match ? match.id : null;
      setActiveTenantId(resolvedId); // api/client holder → header on next call
      setActiveTenantIdState(resolvedId);
      setActiveRole(match ? match.role : null);
      writePersisted(resolvedId);
      return resolvedId;
    },
    [],
  );

  const loadAndReconcile = useCallback(async () => {
    setIsLoading(true);
    try {
      const list = await listTenants();
      setTenants(list);
      applyScope(readPersisted(), list);
    } catch {
      // Transient failure → behave as Personal so the app stays usable.
      setTenants([]);
      applyScope(null, []);
    } finally {
      setIsLoading(false);
      setReconciled(true);
    }
  }, [applyScope]);

  // React to auth identity changes (login / logout / user switch).
  useEffect(() => {
    if (!user) {
      // Logged out → reset to Personal and drop the persisted selection.
      setActiveTenantId(null);
      setActiveTenantIdState(null);
      setActiveRole(null);
      setTenants([]);
      writePersisted(null);
      setIsLoading(false);
      setReconciled(true); // nothing to reconcile; let the login UI render
      return;
    }
    setReconciled(false);
    loadAndReconcile();
    // user.id is the identity that matters; loadAndReconcile is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, loadAndReconcile]);

  const refreshTenants = useCallback(async () => {
    try {
      const list = await listTenants();
      setTenants(list);
      const resolved = applyScope(activeTenantId, list);
      // If the active tenant disappeared, scope just flipped to Personal —
      // every cached list is now wrong-scope, so refetch.
      if (resolved !== activeTenantId) {
        queryClient.invalidateQueries();
      }
    } catch {
      /* keep current state on transient failure */
    }
  }, [activeTenantId, applyScope, queryClient]);

  const setActiveTenant = useCallback(
    (id: string | null) => {
      applyScope(id, tenants);
      // New scope → every cached list/detail is stale. Invalidate ALL so
      // every page refetches under the new tenant.
      queryClient.invalidateQueries();
    },
    [applyScope, tenants, queryClient],
  );

  // Hold back children (and thus their first queries) until reconciled, to
  // avoid a flash of personal-scope data before switching to the saved tenant.
  if (user && !reconciled) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-background">
        <Spinner color="primary" size="lg" />
      </div>
    );
  }

  return (
    <TenantContext.Provider
      value={{
        tenants,
        activeTenantId,
        activeRole,
        isLoading,
        refreshTenants,
        setActiveTenant,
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
