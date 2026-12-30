import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useAuth } from "@/auth/AuthContext";
import { AuthShell, authButtonPlain, authCard } from "@/components/auth/AuthShell";
import { PendingInvitations } from "@/components/auth/PendingInvitations";
import { TextLink } from "@/components/auth/TextLink";
import { WorkspaceChoice } from "@/components/auth/WorkspaceChoice";
import { useCopyOnClick } from "@/components/common/CopyableValue";
import { Button } from "@/components/ui/Button";
import { fieldLabel } from "@/components/ui/fields";
import { usePageTitle } from "@/lib/pageTitle";

/** Shown in place of the app to an account that belongs to no workspace
 *  (#735): it skipped the choice, or left the last one it had. */
export function WaitingForInvitation({ onSettings }: { onSettings: () => void }) {
  const [starting, setStarting] = useState(false);
  if (starting) return <WorkspaceChoice onSkip={() => setStarting(false)} />;
  return <Waiting onSettings={onSettings} onStart={() => setStarting(true)} />;
}

function Waiting({ onSettings, onStart }: { onSettings: () => void; onStart: () => void }) {
  const { t } = useTranslation(["auth", "common", "layout"]);
  usePageTitle(t("waiting.title"));
  const { user, logout } = useAuth();
  const username = user?.username ?? "";
  const { copied, copy } = useCopyOnClick(username);

  return (
    <AuthShell width="md" title={t("waiting.title")} subtitle={t("waiting.subtitle")}>
      <PendingInvitations />
      <div className={authCard}>
        <p id="waiting-username" className={fieldLabel}>
          {t("waiting.username")}
        </p>
        {/* The whole field is the button (#205). */}
        <button
          type="button"
          onClick={copy}
          aria-label={t("layout:copy.copyKindValue", { kind: t("fields.username"), value: username })}
          aria-describedby="waiting-username"
          className="group/copy flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-foreground/[0.08] bg-foreground/[0.04] px-3.5 text-left transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        >
          <span className="min-w-0 truncate text-sm">{username}</span>
          <span className="flex shrink-0 items-center gap-1.5 text-sm font-medium text-link">
            {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
            <span role="status">{t(copied ? "common:actions.copied" : "common:actions.copy")}</span>
          </span>
        </button>
        <p className="mt-4 text-[13px] leading-relaxed text-default-500">{t("waiting.hint")}</p>
      </div>
      <Button variant="outline" size="lg" fullWidth className={`${authButtonPlain} mt-6`} onPress={onStart}>
        {t("waiting.start")}
      </Button>
      <p className="mt-4 flex flex-wrap items-center justify-center gap-x-2 text-[13px] text-default-500">
        <TextLink onClick={onSettings}>{t("waiting.settings")}</TextLink>
        <span aria-hidden>·</span>
        <TextLink onClick={() => void logout()}>{t("requireEmail.signOut")}</TextLink>
      </p>
    </AuthShell>
  );
}
