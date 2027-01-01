import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";

const EVERY_MS = 60_000;

/** While an account has no workspace to open (#735), read again what could
 *  give it one: the account, its tenants, its invitations. On mount, when the
 *  window gets the focus, and once a minute while it is visible. */
export function useWatchWorkspaces(enabled: boolean) {
  const { refresh } = useAuth();
  const { refreshTenants } = useTenant();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    let reading = false;
    const read = () => {
      if (reading || document.visibilityState !== "visible") return;
      reading = true;
      void Promise.all([
        refresh().then(refreshTenants),
        queryClient.invalidateQueries({ queryKey: ["invitations"] }),
      ]).finally(() => {
        reading = false;
      });
    };
    read();
    const timer = window.setInterval(read, EVERY_MS);
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [enabled, refresh, refreshTenants, queryClient]);
}
