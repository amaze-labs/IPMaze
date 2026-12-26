import { useTranslation } from "react-i18next";

import { useAuth } from "@/auth/AuthContext";
import { formatDate } from "@/lib/formatDate";

/** When this account will be suspended and deleted (#681), null while no
 *  deletion is scheduled. */
export function useDeletionText(): string | null {
  const { t } = useTranslation("layout");
  const { user } = useAuth();
  if (!user?.suspended_from || !user.delete_after) return null;
  const deleted = formatDate(user.delete_after);
  // The same moment where the installation has no wait.
  return user.suspended_from === user.delete_after
    ? t("deletion.accountOnce", { deleted })
    : t("deletion.account", { suspended: formatDate(user.suspended_from), deleted });
}
