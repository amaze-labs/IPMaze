import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { LogOut } from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import { formatApiError } from "@/api/client";
import { sendEmailLink } from "@/api/endpoints/users";
import {
  AuthShell,
  authButton,
  authButtonPlain,
  authCard,
} from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { usePageTitle } from "@/lib/pageTitle";

/** Shown in place of the app while the one address an account has waits for
 *  its link and the server requires an email (#614). Coming back to the tab
 *  reads the account again (AuthContext), so the app opens by itself. */
export function ConfirmEmailNotice({
  email,
  onChangeAddress,
}: {
  email: string;
  onChangeAddress: () => void;
}) {
  const { t } = useTranslation("auth");
  usePageTitle(t("confirmEmail.pageTitle"));
  const { refresh, logout } = useAuth();
  const [busy, setBusy] = useState<"check" | "resend" | null>(null);
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);

  async function check() {
    setBusy("check");
    setNotice(null);
    // Confirmed: this page is gone before the line below shows.
    await refresh();
    setNotice({ text: t("confirmEmail.notYet"), failed: true });
    setBusy(null);
  }

  async function resend() {
    setBusy("resend");
    setNotice(null);
    try {
      await sendEmailLink();
      setNotice({ text: t("confirmEmail.resent"), failed: false });
    } catch (err) {
      setNotice({ text: formatApiError(err), failed: true });
      // Confirmed meanwhile in another tab: nothing to send, open the app.
      void refresh();
    } finally {
      setBusy(null);
    }
  }

  return (
    <AuthShell title={t("confirmEmail.title")}>
      <div className={`${authCard} space-y-5`}>
        <p className="text-sm text-default-500 leading-relaxed text-center break-words">
          <Trans
            t={t}
            i18nKey="confirmEmail.sent"
            values={{ email }}
            components={{ b: <span className="font-medium text-foreground" /> }}
          />
        </p>

        {notice && (
          <div
            role={notice.failed ? "alert" : "status"}
            className={`rounded-lg border px-3 py-2 text-xs animate-fade-in ${
              notice.failed
                ? "bg-danger/10 border-danger/20 text-danger"
                : "bg-default/40 border-foreground/[0.08] text-default-600"
            }`}
          >
            {notice.text}
          </div>
        )}

        <Button
          variant="primary"
          size="lg"
          fullWidth
          className={authButton}
          isLoading={busy === "check"}
          isDisabled={busy !== null}
          onPress={() => void check()}>
          {t("confirmEmail.check")}
        </Button>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <Button
            variant="outline"
            fullWidth
            isLoading={busy === "resend"}
            isDisabled={busy !== null}
            onPress={() => void resend()}>
            {t("confirmEmail.resend")}
          </Button>
          <Button variant="outline" fullWidth isDisabled={busy !== null} onPress={onChangeAddress}>
            {t("confirmEmail.change")}
          </Button>
        </div>
        <Button
          variant="outline"
          size="lg"
          fullWidth
          className={authButtonPlain}
          startContent={<LogOut size={16} />}
          onPress={() => void logout()}>
          {t("requireEmail.signOut")}
        </Button>
      </div>
    </AuthShell>
  );
}
