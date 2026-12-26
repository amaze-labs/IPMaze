import { toast } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";

import { cancelAccountDeletion } from "@/api/endpoints/accountDeletion";
import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import i18n from "@/i18n";

/** Keeps an account that was about to be deleted (#681), and the workspaces
 *  that would have gone with it. */
export function useCancelDeletion() {
  const { user, refresh } = useAuth();
  const { refreshTenants } = useTenant();
  return useMutation({
    mutationFn: cancelAccountDeletion,
    onSuccess: async () => {
      const wasSuspended = user?.suspended;
      await refresh();
      // A suspended account has none: TenantContext loads them now.
      if (!wasSuspended) await refreshTenants();
      toast.success(i18n.t("layout:deletion.cancelled"));
    },
  });
}
