import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  ReactNode,
  useCallback,
} from "react";
import { toast } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { apiFetch, ApiError, formatApiError } from "@/api/client";
import { adoptCopy, forgetAll } from "@/api/offlineCache";
import i18n, { applyAccountLanguage } from "@/i18n";
import { User, UserSchema } from "@/api/schemas";
import { AuthConfig, getAuthConfig } from "@/api/endpoints/auth";
import { verifyMfaLogin } from "@/api/endpoints/mfa";
import { getPasskeyLoginOptions, verifyPasskeyLogin } from "@/api/endpoints/passkeys";
import { ERROR_TOAST_MS } from "@/lib/mutationErrors";
import { claimPageDrafts, clearPageDrafts } from "@/lib/pageDrafts";
import { getPasskey } from "@/lib/webauthn";

type AuthState = {
  user: User | null;
  isLoading: boolean;
  // Backend-driven auth configuration (local vs OIDC). null while the
  // initial fetch is in flight — callers should treat this as "unknown"
  // and not render mode-specific UI yet.
  config: AuthConfig | null;
  // The config fetch failed: `config` is not coming.
  configFailed: boolean;
  refresh: () => Promise<void>;
  // Resolves with `mfaRequired: true` when the password was accepted but a
  // second factor is still due — no session exists yet; call `verifyMfa`.
  login: (
    username: string,
    password: string,
  ) => Promise<{ mfaRequired: boolean }>;
  // Step 2 of a two-factor login: completes the pending challenge and
  // establishes the session.
  verifyMfa: (code: string) => Promise<void>;
  /** Signs in with a passkey alone, no second step. Throws `PasskeyCancelled`
   *  when none was used, or `signal` was aborted. */
  loginWithPasskey: (signal: AbortSignal) => Promise<void>;
  /** False when the server didn't sign out (said in a toast): the session is
   *  still valid, and so is everything on screen. */
  logout: () => Promise<boolean>;
  /** The account was just deleted, its session with it: end it here and in the
   *  other tabs. */
  accountDeleted: () => Promise<void>;
  register: (
    username: string,
    password: string,
    fullName?: string,
    email?: string,
  ) => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

// Per-tab guard for the OIDC auto-login redirect (see LoginPage). Stored in
// sessionStorage so it survives the full-page redirect to the IdP and back,
// but resets when the tab closes. It is SET before we initiate an auto-login
// (so a failed attempt can't loop) and on explicit logout (so signing out
// doesn't immediately bounce the user back in); it is CLEARED once a session
// is successfully established, so a later session expiry can auto-login again.
export const OIDC_AUTOLOGIN_FLAG = "ipmaze.oidc.autologin_attempted";

/** Keeps the login page from going to the identity provider by itself, until
 *  the next session. */
export function suppressAutoLogin() {
  try {
    sessionStorage.setItem(OIDC_AUTOLOGIN_FLAG, "1");
  } catch {
    /* sessionStorage unavailable — ignore */
  }
}

/** Undoes it, when what it was for didn't happen. */
export function allowAutoLogin() {
  try {
    sessionStorage.removeItem(OIDC_AUTOLOGIN_FLAG);
  } catch {
    /* sessionStorage unavailable — ignore */
  }
}

// Tabs of one browser share one session cookie (#462): a sign-out, or a
// sign-in as someone else, in one tab is said to the others, which end
// their session or re-read who they are. A tab that comes back to the
// foreground re-reads it too (a browser without BroadcastChannel).
const SESSION_CHANNEL = "ipmaze.session";
type SessionMessage = { type: "signed-out"; expired: boolean } | { type: "signed-in"; userId: string };

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [configFailed, setConfigFailed] = useState(false);
  const queryClient = useQueryClient();
  // The account this tab last showed: its queries are in memory under keys
  // that carry no user (#397).
  const shownUserId = useRef<string | null>(null);
  // It was found suspended (#681): what it had loaded is gone already.
  const shownSuspended = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);
  const tell = (msg: SessionMessage) => {
    try {
      channel.current?.postMessage(msg);
    } catch {
      /* the channel is closed — nothing to tell */
    }
  };

  // The session is over (sign-out, a 401): nothing of the account stays in
  // the browser — neither the queries in memory nor the offline copy (#331).
  // `tellOthers` is false when another tab said so: it already told them.
  // Only the pages being written outlive a session that expired (#639).
  const endSession = useCallback(
    async ({ tellOthers = true, expired = false }: { tellOthers?: boolean; expired?: boolean } = {}) => {
      if (!expired) clearPageDrafts();
      const wasShown = shownUserId.current !== null;
      shownUserId.current = null;
      queryClient.clear();
      setUser(null);
      if (tellOthers && wasShown) tell({ type: "signed-out", expired });
      await adoptCopy(null);
      await forgetAll();
    },
    [queryClient],
  );

  // `keepShown` false: the browser is signed in as someone else, so the
  // account on screen must go even if the new one can't be read.
  const readAccount = useCallback(async (keepShown: boolean) => {
    try {
      // `tenant: null`: the account is the same in every workspace, and a load
      // (no workspace yet) must find it in the offline copy (#537).
      const me = UserSchema.parse(await apiFetch<unknown>("/api/users/me", { tenant: null }));
      // Another account than the one shown so far: drop the previous one's
      // data before the first render of the new one (#397).
      if (shownUserId.current !== null && shownUserId.current !== me.id) queryClient.clear();
      const changed = shownUserId.current !== me.id;
      shownUserId.current = me.id;
      claimPageDrafts(me.id);
      // Suspended (#681): nothing it can still read, so nothing of it stays
      // here, offline copy included, until the deletion is cancelled.
      await adoptCopy(me.suspended ? null : me.id);
      if (me.suspended) await forgetAll();
      if (me.suspended && !shownSuspended.current) queryClient.clear();
      shownSuspended.current = me.suspended;
      setUser(me);
      if (changed) tell({ type: "signed-in", userId: me.id });
      // A session is live — let a future expiry trigger a fresh single
      // auto-login attempt (and clear any suppression left by a prior logout).
      allowAutoLogin();
    } catch (err) {
      const signedOut = err instanceof ApiError && err.status === 401;
      // Only a 401 says the session is over (#540): IPMaze restarting, or a
      // proxy's 502, says nothing about it, and the account shown stays.
      if (signedOut || !keepShown || shownUserId.current === null) setUser(null);
      if (!signedOut) {
        // eslint-disable-next-line no-console
        console.warn("auth refresh failed:", err);
      }
    } finally {
      setIsLoading(false);
    }
  }, [queryClient]);
  const refresh = useCallback(() => readAccount(true), [readAccount]);

  // Fetch the auth config once on mount. `config` stays null on failure
  // — consumers (LoginPage, RegisterPage, SettingsModal) treat null as
  // "still loading" and render a spinner / connecting state. Falling
  // back to "local" here would show the password form on an instance
  // that is actually in OIDC mode but momentarily unreachable, which
  // makes the user think their password is the problem.
  useEffect(() => {
    let cancelled = false;
    getAuthConfig()
      .then((cfg) => {
        if (!cancelled) setConfig(cfg);
      })
      .catch((err) => {
        if (!cancelled) {
          setConfigFailed(true);
          // eslint-disable-next-line no-console
          console.warn("failed to load /api/auth/config:", err);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    refresh();
    const onUnauthorized = () => void endSession({ expired: true });
    window.addEventListener("ipmaze:unauthorized", onUnauthorized);
    return () => window.removeEventListener("ipmaze:unauthorized", onUnauthorized);
  }, [refresh, endSession]);

  // The day came with the app open (#681): every query of the page is refused
  // at once, and one reading of the account opens the page that says why.
  useEffect(() => {
    let reading = false;
    const onSuspended = () => {
      if (reading) return;
      reading = true;
      void refresh().finally(() => {
        reading = false;
      });
    };
    window.addEventListener("ipmaze:account-suspended", onSuspended);
    return () => window.removeEventListener("ipmaze:account-suspended", onSuspended);
  }, [refresh]);

  // What the other tabs of this browser say (#462).
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(SESSION_CHANNEL);
    channel.current = ch;
    ch.onmessage = (e: MessageEvent<SessionMessage>) => {
      const msg = e.data;
      if (msg?.type === "signed-out" && shownUserId.current !== null) {
        // On purpose: this tab must not sign in again by itself either. After
        // a deletion that would make a new, empty account (#681).
        if (!msg.expired) suppressAutoLogin();
        void endSession({ tellOthers: false, expired: msg.expired });
      }
      else if (msg?.type === "signed-in" && msg.userId !== shownUserId.current) void readAccount(false);
    };
    return () => {
      channel.current = null;
      ch.close();
    };
  }, [readAccount, endSession]);

  // Back in the foreground: still the same account? (#462)
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && shownUserId.current !== null) void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);

  // The account's language wins over the browser's (#330); null clears the
  // mirror so the browser's applies again.
  const accountLanguage = user?.language;
  useEffect(() => {
    if (user) void applyAccountLanguage(accountLanguage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, accountLanguage]);

  const login = useCallback(
    async (username: string, password: string) => {
      if (config?.mode === "oidc") {
        throw new Error(i18n.t("layout:auth.passwordLoginOidc"));
      }
      const res = await apiFetch<{ mfa_required?: boolean }>("/api/login", {
        method: "POST",
        json: { username, password },
      });
      if (res?.mfa_required) {
        // Password step passed; the backend set the MFA-pending cookie
        // instead of a session. Nothing to refresh yet.
        return { mfaRequired: true };
      }
      await refresh();
      return { mfaRequired: false };
    },
    [refresh, config]
  );

  const verifyMfa = useCallback(
    async (code: string) => {
      await verifyMfaLogin(code);
      await refresh();
    },
    [refresh],
  );

  const loginWithPasskey = useCallback(async (signal: AbortSignal) => {
    await verifyPasskeyLogin(await getPasskey(await getPasskeyLoginOptions(), signal));
    await refresh();
  }, [refresh]);

  const register = useCallback(
    async (
      username: string,
      password: string,
      fullName?: string,
      email?: string,
    ) => {
      if (config?.mode === "oidc") {
        throw new Error(i18n.t("layout:auth.registrationOidc"));
      }
      await apiFetch("/api/register", {
        method: "POST",
        json: { username, password, full_name: fullName, email },
      });
      await login(username, password);
    },
    [login, config],
  );

  const logout = useCallback(async () => {
    // Suppress OIDC auto-login after an explicit sign-out, so the user lands
    // on the login screen instead of being bounced straight back in.
    suppressAutoLogin();
    try {
      await apiFetch("/api/logout", { method: "POST" });
    } catch (err) {
      // A 401: the session was already over. Anything else and the cookie still
      // opens the account (#550): the login page would say otherwise.
      if (!(err instanceof ApiError) || err.status !== 401) {
        allowAutoLogin();
        toast.danger(i18n.t("layout:auth.signOutFailed", { reason: formatApiError(err) }), { timeout: ERROR_TOAST_MS });
        return false;
      }
    }
    await endSession();
    return true;
  }, [endSession]);

  // No `/api/logout`: the API ended the session with the account.
  const accountDeleted = useCallback(async () => {
    suppressAutoLogin();
    await endSession();
  }, [endSession]);

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        config,
        configFailed,
        refresh,
        login,
        verifyMfa,
        loginWithPasskey,
        logout,
        accountDeleted,
        register,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
