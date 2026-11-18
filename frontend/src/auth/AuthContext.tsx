import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  ReactNode,
  useCallback,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { apiFetch, ApiError } from "@/api/client";
import { adoptCopy, forgetAll } from "@/api/offlineCache";
import i18n, { applyAccountLanguage } from "@/i18n";
import { User, UserSchema } from "@/api/schemas";
import { AuthConfig, getAuthConfig } from "@/api/endpoints/auth";
import { verifyMfaLogin } from "@/api/endpoints/mfa";

type AuthState = {
  user: User | null;
  isLoading: boolean;
  // Backend-driven auth configuration (local vs OIDC). null while the
  // initial fetch is in flight — callers should treat this as "unknown"
  // and not render mode-specific UI yet.
  config: AuthConfig | null;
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
  logout: () => Promise<void>;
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

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const queryClient = useQueryClient();
  // The account this tab last showed: its queries are in memory under keys
  // that carry no user (#397).
  const shownUserId = useRef<string | null>(null);

  // The session is over (sign-out, a 401): nothing of the account stays in
  // the browser — neither the queries in memory nor the offline copy (#331).
  const endSession = useCallback(async () => {
    shownUserId.current = null;
    queryClient.clear();
    setUser(null);
    await adoptCopy(null);
    await forgetAll();
  }, [queryClient]);

  const refresh = useCallback(async () => {
    try {
      const me = UserSchema.parse(await apiFetch<unknown>("/api/users/me"));
      // Another account than the one shown so far: drop the previous one's
      // data before the first render of the new one (#397).
      if (shownUserId.current !== null && shownUserId.current !== me.id) queryClient.clear();
      shownUserId.current = me.id;
      await adoptCopy(me.id);
      setUser(me);
      // A session is live — let a future expiry trigger a fresh single
      // auto-login attempt (and clear any suppression left by a prior logout).
      try {
        sessionStorage.removeItem(OIDC_AUTOLOGIN_FLAG);
      } catch {
        /* sessionStorage unavailable (private mode / SSR) — ignore */
      }
    } catch (err) {
      setUser(null);
      if (!(err instanceof ApiError) || err.status !== 401) {
        // eslint-disable-next-line no-console
        console.warn("auth refresh failed:", err);
      }
    } finally {
      setIsLoading(false);
    }
  }, [queryClient]);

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
    const onUnauthorized = () => void endSession();
    window.addEventListener("ipmaze:unauthorized", onUnauthorized);
    return () => window.removeEventListener("ipmaze:unauthorized", onUnauthorized);
  }, [refresh, endSession]);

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
        // Password step passed; the backend set the `mfa_pending` cookie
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
    try {
      sessionStorage.setItem(OIDC_AUTOLOGIN_FLAG, "1");
    } catch {
      /* sessionStorage unavailable — ignore */
    }
    try {
      await apiFetch("/api/logout", { method: "POST" });
    } catch {
      // ignore network errors on logout
    } finally {
      await endSession();
    }
  }, [endSession]);

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        config,
        refresh,
        login,
        verifyMfa,
        logout,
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
