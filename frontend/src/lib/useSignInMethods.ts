import { useQuery, useQueryClient } from "@tanstack/react-query";

import { getMfaStatus } from "@/api/endpoints/mfa";
import { listPasskeys } from "@/api/endpoints/passkeys";
import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import { passkeysSupported } from "@/lib/webauthn";

/** How the signed-in local account can sign in, for the sections and dialogs of
 *  Settings → Security that show it, change it, or ask for a proof of it. */
export function useSignInMethods() {
  const queryClient = useQueryClient();
  const { config, refresh } = useAuth();
  const { refreshTenants } = useTenant();
  const mfa = useQuery({ queryKey: ["mfa-status"], queryFn: getMfaStatus });
  const passkeys = useQuery({ queryKey: ["passkeys"], queryFn: listPasskeys });

  const codesLeft = mfa.data?.recovery_codes_remaining ?? null;

  return {
    mfa,
    passkeys,
    /** Recovery codes left; null while the account has no strong factor. */
    codesLeft,
    hasTotp: !!mfa.data?.enabled,
    /** TOTP, or any passkey, one not usable here included: the password alone
     *  is then no proof. */
    hasStrongFactor: codesLeft !== null || !!passkeys.data?.length,
    /** The browser can be asked for one. Whether this device has it, only the
     *  browser knows. */
    canUsePasskey:
      !!config?.passkeys_enabled && passkeysSupported() && !!passkeys.data?.some((p) => p.usable),
    /** After any change: it also moves the user's flags, and which workspaces a
     *  two-factor policy keeps closed (#414). */
    refreshAll: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["mfa-status"] }),
        queryClient.invalidateQueries({ queryKey: ["passkeys"] }),
      ]);
      await refresh();
      await refreshTenants();
    },
  };
}
