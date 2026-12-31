import { useState } from "react";
import { Building2, LogOut, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import { AuthShell, authButton, authButtonPlain, authCard } from "@/components/auth/AuthShell";
import { TextLink } from "@/components/auth/TextLink";
import { WorkspaceChoice } from "@/components/auth/WorkspaceChoice";
import { Button } from "@/components/ui/Button";
import { fieldLabel } from "@/components/ui/fields";
import { usePageTitle } from "@/lib/pageTitle";

/** Shown in place of the app when every tenant of an account with no personal
 *  workspace asks for the two-factor it doesn't have (#414, #735). */
export function TwoFactorNeeded({ onSetUp }: { onSetUp: () => void }) {
  const [starting, setStarting] = useState(false);
  if (starting) return <WorkspaceChoice onSkip={() => setStarting(false)} />;
  return <Needed onSetUp={onSetUp} onStart={() => setStarting(true)} />;
}

function Needed({ onSetUp, onStart }: { onSetUp: () => void; onStart: () => void }) {
  const { t } = useTranslation("auth");
  usePageTitle(t("twoFactorNeeded.title"));
  const { logout } = useAuth();
  const { tenants } = useTenant();

  return (
    <AuthShell title={t("twoFactorNeeded.title")} subtitle={t("twoFactorNeeded.subtitle")}>
      <div className={`${authCard} space-y-5`}>
        <section>
          <h2 className={fieldLabel}>{t("twoFactorNeeded.workspaces")}</h2>
          <ul className="divide-y divide-foreground/[0.06] rounded-medium border border-foreground/[0.08]">
            {tenants.map((tenant) => (
              <li key={tenant.id} className="flex items-center gap-2.5 px-3 py-2 text-sm font-medium">
                <Building2 size={16} className="shrink-0 text-default-500" aria-hidden />
                <span className="min-w-0 break-words">{tenant.name}</span>
              </li>
            ))}
          </ul>
        </section>
        <p className="text-xs leading-relaxed text-default-500">{t("twoFactorNeeded.passkey")}</p>
        <Button
          variant="primary"
          size="lg"
          fullWidth
          className={authButton}
          startContent={<ShieldCheck size={16} />}
          onPress={onSetUp}
        >
          {t("twoFactorNeeded.setUp")}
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
      <p className="mt-6 text-center text-[13px]">
        <TextLink onClick={onStart}>{t("waiting.start")}</TextLink>
      </p>
    </AuthShell>
  );
}
