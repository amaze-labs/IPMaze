import { useState } from "react";
import { LogOut, RotateCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import { AuthShell, authButton, authButtonPlain, authCard } from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { usePageTitle } from "@/lib/pageTitle";

/** The tenants of an account with no personal workspace couldn't be read
 *  (#735): saying it belongs to none would be a guess. */
export function WorkspacesNotLoaded() {
  const { t } = useTranslation(["auth", "common"]);
  usePageTitle(t("workspacesNotLoaded.title"));
  const { logout } = useAuth();
  const { refreshTenants } = useTenant();
  const [reading, setReading] = useState(false);

  return (
    <AuthShell title={t("workspacesNotLoaded.title")} subtitle={t("workspacesNotLoaded.subtitle")}>
      <div className={`${authCard} space-y-5`}>
        <Button
          variant="primary"
          size="lg"
          fullWidth
          className={authButton}
          startContent={<RotateCw size={16} />}
          isLoading={reading}
          onPress={() => {
            setReading(true);
            void refreshTenants().finally(() => setReading(false));
          }}
        >
          {t("common:actions.retry")}
        </Button>
        <Button
          variant="outline"
          size="lg"
          fullWidth
          className={authButtonPlain}
          startContent={<LogOut size={16} />}
          onPress={() => void logout()}
        >
          {t("requireEmail.signOut")}
        </Button>
      </div>
    </AuthShell>
  );
}
