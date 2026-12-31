// The unlocked Wi-Fi vault keys of this tab (#351). A key lives only in
// memory, per scope, until the tab is closed, "Lock" is pressed or the user
// signs out — never in localStorage / sessionStorage. Whether a password is
// encrypted is read off the value itself (`isWifiSecret`), never off a
// fetch: an offline tab or a failed request must not show an envelope as a
// password.
//
// A key is kept WITH the verifier of the vault it opened (#461): once the
// scope's vault is another one — the passphrase changed in another tab or by
// another admin, a backup restored — the key no longer counts, the tab is
// locked again, and nothing is encrypted with a key nobody can open later.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { getWifiVault, wifiVaultKey, type WifiVaultState } from "@/api/endpoints/wifiVault";
import { isEnterpriseSecurity, type Wifi } from "@/api/schemas";
import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import { decryptSecret, isWifiSecret, openVault } from "@/lib/wifiVault";

type VaultContextValue = {
  /** The active scope's vault state; undefined while it loads. */
  state: WifiVaultState | undefined;
  /** The active scope's key, when unlocked. */
  key: CryptoKey | undefined;
  /** False on a wrong passphrase. */
  unlock: (passphrase: string) => Promise<boolean>;
  lock: () => void;
  /** Settings act on a scope that may not be the active one. A key is
   *  always given with the verifier of the vault it opens. */
  setKeyFor: (scope: string | null, unlocked: Unlocked | undefined) => void;
  /** Before encrypting: the key, re-checked against the vault the server
   *  holds NOW; undefined (and the tab locked) when it changed since. */
  confirmKey: () => Promise<CryptoKey | undefined>;
  plain: (key: CryptoKey) => Map<string, string>;
};

type Unlocked = { key: CryptoKey; verifier: string };

const WifiVaultContext = createContext<VaultContextValue | null>(null);
const scopeId = (scope: string | null) => scope ?? "personal";

export function WifiVaultProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { tenants, activeTenantId, hasPersonal } = useTenant();
  const sites = tenants.find((w) => w.id === activeTenantId)?.sites;
  const queryClient = useQueryClient();
  const [keys, setKeys] = useState<Record<string, Unlocked>>({});
  // Decrypted values per key, so a re-render never decrypts twice.
  const cache = useRef(new WeakMap<CryptoKey, Map<string, string>>());

  // Signing out (or in as someone else) forgets every key.
  useEffect(() => setKeys({}), [user?.id]);

  const { data: state } = useQuery({
    queryKey: wifiVaultKey(activeTenantId),
    queryFn: () => getWifiVault(),
    // No workspace at all (#735): there is none to ask about.
    enabled: !!user && !user.suspended && (activeTenantId !== null || hasPersonal)
      // Nor for an access that isn't given the passwords (#742): a 403.
      && (!sites || sites.wifi_passwords),
  });

  const setKeyFor = useCallback((scope: string | null, unlocked: Unlocked | undefined) => {
    setKeys((prev) => {
      const next = { ...prev };
      if (unlocked) next[scopeId(scope)] = unlocked;
      else delete next[scopeId(scope)];
      return next;
    });
  }, []);

  // The vault changed under this tab (#461): its key opens nothing new.
  const entry = keys[scopeId(activeTenantId)];
  const current = state?.vault?.verifier;
  const key = entry && state && entry.verifier === current ? entry.key : undefined;
  useEffect(() => {
    if (entry && state && entry.verifier !== current) setKeyFor(activeTenantId, undefined);
  }, [entry, state, current, activeTenantId, setKeyFor]);

  const unlock = useCallback(
    async (passphrase: string) => {
      if (!state?.vault) return false;
      const opened = await openVault(passphrase, state.vault);
      if (opened) setKeyFor(activeTenantId, { key: opened, verifier: state.vault.verifier });
      return !!opened;
    },
    [state, activeTenantId, setKeyFor],
  );

  const confirmKey = useCallback(async () => {
    if (!entry) return undefined;
    const fresh = await queryClient.fetchQuery({
      queryKey: wifiVaultKey(activeTenantId),
      queryFn: () => getWifiVault(),
      staleTime: 0,
    });
    if (fresh.vault?.verifier === entry.verifier) return entry.key;
    setKeyFor(activeTenantId, undefined);
    return undefined;
  }, [entry, queryClient, activeTenantId, setKeyFor]);

  const plain = useCallback((key: CryptoKey) => {
    let m = cache.current.get(key);
    if (!m) cache.current.set(key, (m = new Map()));
    return m;
  }, []);

  const value = useMemo<VaultContextValue>(
    () => ({
      state,
      key,
      unlock,
      lock: () => setKeyFor(activeTenantId, undefined),
      setKeyFor,
      confirmKey,
      plain,
    }),
    [state, key, activeTenantId, unlock, setKeyFor, confirmKey, plain],
  );
  return <WifiVaultContext.Provider value={value}>{children}</WifiVaultContext.Provider>;
}

export function useWifiVault() {
  const ctx = useContext(WifiVaultContext);
  if (!ctx) throw new Error("useWifiVault must be used within WifiVaultProvider");
  return ctx;
}

/** A Wi-Fi as the pages draw it: `password` in clear when the scope is
 *  unlocked (or was never encrypted), and `sealed` when it is an envelope
 *  this tab can't open — then `password` is null and nothing may show it.
 *  `hidden`: this access isn't given the passwords (#742), so nobody can say
 *  here whether one is recorded. An open or Enterprise network has none. */
export type OpenWifi = Wifi & { sealed: boolean; hidden: boolean };

const isHidden = (w: Wifi) => !!w._withheld?.includes("password") && !!w.security && !isEnterpriseSecurity(w.security);

export function useOpenWifis(wifis: Wifi[] | undefined): OpenWifi[] | undefined {
  const { key, plain } = useWifiVault();
  const [, bump] = useState(0);
  const known = key ? plain(key) : undefined;

  useEffect(() => {
    if (!key || !wifis || !known) return;
    const todo = wifis.map((w) => w.password).filter((p): p is string => isWifiSecret(p) && !known.has(p));
    if (todo.length === 0) return;
    let live = true;
    Promise.all(
      todo.map((env) =>
        decryptSecret(key, env).then(
          (p) => known.set(env, p),
          () => undefined, // not this key's: stays sealed
        ),
      ),
    ).then(() => live && bump((n) => n + 1));
    return () => {
      live = false;
    };
  }, [key, wifis, known]);

  return useMemo(
    () =>
      wifis?.map((w) => {
        if (!isWifiSecret(w.password)) return { ...w, sealed: false, hidden: isHidden(w) };
        const p = known?.get(w.password);
        return p !== undefined ? { ...w, password: p, sealed: false, hidden: false } : { ...w, password: null, sealed: true, hidden: false };
      }),
    // `bump` re-runs this through the state change above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [wifis, known, known?.size],
  );
}

export function useOpenWifi(wifi: Wifi | undefined): OpenWifi | undefined {
  const list = useMemo(() => (wifi ? [wifi] : undefined), [wifi]);
  return useOpenWifis(list)?.[0];
}
