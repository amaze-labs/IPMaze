import { useEffect } from "react";
import { useMutation } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";

import { useAuth } from "@/auth/AuthContext";
import { formatApiError } from "@/api/client";
import { cancelPendingEmail, sendEmailLink } from "@/api/endpoints/users";
import { Button } from "@/components/ui/Button";

/** Under the email field (#614): the address that waits for its link, or that
 *  the one in use was never confirmed. Nothing where the server sends no
 *  email. */
export function EmailConfirmation() {
  const { t } = useTranslation("settings");
  const { user, config, refresh } = useAuth();
  const send = useMutation({
    meta: { errorToast: false }, // shown here (#287)
    mutationFn: sendEmailLink,
    onSettled: refresh,
  });
  const cancel = useMutation({
    meta: { errorToast: false },
    mutationFn: cancelPendingEmail,
    onSettled: refresh,
  });

  const pending = user?.pending_email ?? null;
  const { reset: resetSend } = send;
  const { reset: resetCancel } = cancel;
  // Another address: what was said about the one before is over.
  useEffect(() => {
    if (pending === null) resetSend();
    resetCancel();
  }, [pending, resetSend, resetCancel]);

  if (!config?.email_confirmation_enabled || !user) return null;
  if (!pending && (!user.email || user.email_verified)) return null;

  const error = send.error ?? cancel.error;
  const busy = send.isPending || cancel.isPending;
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-foreground/[0.08] bg-default/30 px-3 py-2">
      <div className="min-w-0 flex-1 basis-56 text-xs text-default-600 break-words">
        {pending ? (
          <Trans
            t={t}
            i18nKey="profile.emailPending"
            values={{ email: pending }}
            components={{ b: <span className="font-medium text-foreground" /> }}
          />
        ) : (
          t("profile.emailUnconfirmed")
        )}
        {error ? (
          <p role="alert" className="mt-1 text-danger">{formatApiError(error)}</p>
        ) : send.isSuccess ? (
          <p role="status" className="mt-1">{t("profile.emailSent")}</p>
        ) : null}
      </div>
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          isLoading={send.isPending}
          isDisabled={busy}
          onPress={() => send.mutate()}>
          {t(pending ? "profile.emailSendAgain" : "profile.emailSendLink")}
        </Button>
        {pending && (
          <Button
            variant="ghost"
            size="sm"
            isLoading={cancel.isPending}
            isDisabled={busy}
            onPress={() => cancel.mutate()}>
            {t("profile.emailCancel")}
          </Button>
        )}
      </div>
    </div>
  );
}
