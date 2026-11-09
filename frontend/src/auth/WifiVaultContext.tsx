// The unlocked Wi-Fi vault keys of this tab (#351). A key lives only in
// memory, per scope, until the tab is closed, "Lock" is pressed or the user
// signs out — never in localStorage / sessionStorage. Whether a password is
// encrypted is read off the value itself (`isWifiSecret`), never off a
// fetch: an offline tab or a failed request must not show an envelope as a
// password.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import { getWifiVault, wifiVaultKey, type WifiVaultState } from "@/api/endpoints/wifiVault";
import type { Wifi } from "@/api/schemas";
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
  /** Settings act on a scope that may not be the active one. */
  setKeyFor: (scope: string | null, key: CryptoKey | undefined) => void;
  plain: (key: CryptoKey) => Map<string, string>;
};

const WifiVaultContext = createContext<VaultContextValue | null>(null);
const scopeId = (scope: string | null) => scope ?? "personal";

export function WifiVaultProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { activeTenantId } = useTenant();
  const [keys, setKeys] = useState<Record<string, CryptoKey>>({});
  // Decrypted values per key, so a re-render never decrypts twice.
  const cache = useRef(new WeakMap<CryptoKey, Map<string, string>>());

  // Signing out (or in as someone else) forgets every key.
  useEffect(() => setKeys({}), [user?.id]);

  const { data: state } = useQuery({
    queryKey: wifiVaultKey(activeTenantId),
    queryFn: () => getWifiVault(),
    enabled: !!user,
  });

  const setKeyFor = useCallback((scope: string | null, key: CryptoKey | undefined) => {
    setKeys((prev) => {
      const next = { ...prev };
      if (key) next[scopeId(scope)] = key;
      else delete next[scopeId(scope)];
      return next;
    });
  }, []);

  const unlock = useCallback(
    async (passphrase: string) => {
      if (!state?.vault) return false;
      const key = await openVault(passphrase, state.vault);
      if (key) setKeyFor(activeTenantId, key);
      return !!key;
    },
    [state, activeTenantId, setKeyFor],
  );

  const plain = useCallback((key: CryptoKey) => {
    let m = cache.current.get(key);
    if (!m) cache.current.set(key, (m = new Map()));
    return m;
  }, []);

  const value = useMemo<VaultContextValue>(
    () => ({
      state,
      key: keys[scopeId(activeTenantId)],
      unlock,
      lock: () => setKeyFor(activeTenantId, undefined),
      setKeyFor,
      plain,
    }),
    [state, keys, activeTenantId, unlock, setKeyFor, plain],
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
 *  this tab can't open — then `password` is null and nothing may show it. */
export type OpenWifi = Wifi & { sealed: boolean };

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
        if (!isWifiSecret(w.password)) return { ...w, sealed: false };
        const p = known?.get(w.password);
        return p !== undefined ? { ...w, password: p, sealed: false } : { ...w, password: null, sealed: true };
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
