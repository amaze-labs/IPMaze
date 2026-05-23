import {
  createContext,
  useContext,
  useEffect,
  useState,
  ReactNode,
  useCallback,
} from "react";
import { apiFetch, ApiError } from "@/api/client";
import { User, UserSchema } from "@/api/schemas";
import { AuthConfig, getAuthConfig } from "@/api/endpoints/auth";

type AuthState = {
  user: User | null;
  isLoading: boolean;
  // Backend-driven auth configuration (local vs OIDC). null while the
  // initial fetch is in flight — callers should treat this as "unknown"
  // and not render mode-specific UI yet.
  config: AuthConfig | null;
  refresh: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  register: (
    username: string,
    password: string,
    fullName?: string,
    email?: string,
  ) => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [config, setConfig] = useState<AuthConfig | null>(null);

  const refresh = useCallback(async () => {
    try {
      const data = await apiFetch<unknown>("/api/users/me");
      setUser(UserSchema.parse(data));
    } catch (err) {
      setUser(null);
      if (!(err instanceof ApiError) || err.status !== 401) {
        // eslint-disable-next-line no-console
        console.warn("auth refresh failed:", err);
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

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
    const onUnauthorized = () => setUser(null);
    window.addEventListener("ipmaze:unauthorized", onUnauthorized);
    return () => window.removeEventListener("ipmaze:unauthorized", onUnauthorized);
  }, [refresh]);

  const login = useCallback(
    async (username: string, password: string) => {
      if (config?.mode === "oidc") {
        throw new Error("Password login is not available in OIDC mode");
      }
      await apiFetch("/api/login", {
        method: "POST",
        json: { username, password },
      });
      await refresh();
    },
    [refresh, config]
  );

  const register = useCallback(
    async (
      username: string,
      password: string,
      fullName?: string,
      email?: string,
    ) => {
      if (config?.mode === "oidc") {
        throw new Error("Registration is not available in OIDC mode");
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
    try {
      await apiFetch("/api/logout", { method: "POST" });
    } catch {
      // ignore network errors on logout
    } finally {
      setUser(null);
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{ user, isLoading, config, refresh, login, logout, register }}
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
