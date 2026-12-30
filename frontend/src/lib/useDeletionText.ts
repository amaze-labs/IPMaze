import { useTranslation } from "react-i18next";

import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import { formatDate } from "@/lib/formatDate";
import { formatList } from "@/lib/formatList";

/** When this account will be suspended and deleted (#681), null while no
 *  deletion is scheduled; and the workspaces that go because no owner is left
 *  (#738), which can still be handed over. */
export function useDeletionText(): string | null {
  const { t } = useTranslation("layout");
  const { user } = useAuth();
  const { tenants } = useTenant();
  if (!user?.suspended_from || !user.delete_after) return null;
  const deleted = formatDate(user.delete_after);
  // The same moment where the installation has no wait.
  const account = user.suspended_from === user.delete_after
    ? t("deletion.accountOnce", { deleted })
    : t("deletion.account", { suspended: formatDate(user.suspended_from), deleted });
  const going = tenants.filter((w) => w.is_owner && w.delete_after).map((w) => w.name);
  if (going.length === 0) return account;
  const workspaces = t("deletion.accountWorkspaces", {
    names: formatList(going),
    date: formatDate(user.suspended_from),
  });
  return `${account} ${workspaces}`;
}
