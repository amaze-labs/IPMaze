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

type AuthState = {
  user: User | null;
  isLoading: boolean;
  refresh: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  register: (username: string, password: string, fullName?: string) => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);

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

  useEffect(() => {
    refresh();
    const onUnauthorized = () => setUser(null);
    window.addEventListener("ipmaze:unauthorized", onUnauthorized);
    return () => window.removeEventListener("ipmaze:unauthorized", onUnauthorized);
  }, [refresh]);

  const login = useCallback(
    async (username: string, password: string) => {
      await apiFetch("/api/login", {
        method: "POST",
        json: { username, password },
      });
      await refresh();
    },
    [refresh]
  );

  const register = useCallback(
    async (username: string, password: string, fullName?: string) => {
      await apiFetch("/api/register", {
        method: "POST",
        json: { username, password, full_name: fullName },
      });
      await login(username, password);
    },
    [login]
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
      value={{ user, isLoading, refresh, login, logout, register }}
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
