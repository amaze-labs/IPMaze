import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { format } from "date-fns";
import { useTranslation } from "react-i18next";
import { RotateCw, ShieldCheck, ShieldOff } from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import { dateFnsLocale } from "@/lib/dateLocale";
import { useSignInMethods } from "@/lib/useSignInMethods";
import { disableMfa, regenerateRecoveryCodes } from "@/api/endpoints/mfa";
import { MfaChallengeModal } from "@/components/settings/MfaChallengeModal";
import { MfaSetupModal } from "@/components/settings/MfaSetupModal";
import { RecoveryCodesModal } from "@/components/settings/RecoveryCodes";
import { Button } from "@/components/ui/Button";
import { ModalSection } from "@/components/ui/Modal";

/** Settings → Security → Two-factor authentication. Local mode only (the
 *  caller gates on that). The recovery codes are the account's, not the
 *  authenticator app's: with a passkey they are shown here with TOTP off too. */
export function MfaSection() {
  const { t } = useTranslation(["settings", "common"]);
  const { user } = useAuth();
  const { mfa, passkeys, codesLeft, hasTotp, canUsePasskey, refreshAll } = useSignInMethods();

  const [setupOpen, setSetupOpen] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  const [regenOpen, setRegenOpen] = useState(false);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);

  const disableMutation = useMutation({
    meta: { errorToast: false }, // the proof form shows it (#287)
    mutationFn: disableMfa,
    onSuccess: () => void refreshAll(),
  });
  const regenMutation = useMutation({
    meta: { errorToast: false }, // the proof form shows it (#287)
    mutationFn: regenerateRecoveryCodes,
    onSuccess: (codes) => {
      setNewCodes(codes);
      void refreshAll();
    },
  });

  const status = mfa.data;
  const lowOnCodes = codesLeft !== null && codesLeft <= 2;
  // The modals' context line: the account they act on.
  const account = user ? <span className="font-mono">{user.username}</span> : undefined;

  const codesLeftLine = codesLeft !== null && (
    <p className={`text-xs ${lowOnCodes ? "text-warning" : "text-default-500"}`}>
      {t(lowOnCodes ? "mfa.codesLeftLow" : "mfa.codesLeft", { remaining: codesLeft })}
    </p>
  );
  // New codes take a code of the app or a passkey: not offered with neither.
  const regenerateButton = codesLeft !== null && (hasTotp || canUsePasskey) && (
    <Button
      type="button"
      variant="outline"
      size="sm"
      startContent={<RotateCw size={12} />}
      className="font-medium"
      onPress={() => setRegenOpen(true)}
    >
      {t("mfa.regenerate")}
    </Button>
  );

  return (
    <ModalSection icon={ShieldCheck} title={t("mfa.title")}>

      {mfa.isLoading || passkeys.isLoading ? (
        <p className="text-xs italic text-default-500">{t("common:states.loading")}</p>
      ) : mfa.isError ? (
        <p className="text-[11px] text-danger">
          {t("mfa.loadFailed")}
        </p>
      ) : status?.enabled ? (
        <div className="space-y-3">
          <div className="flex items-start gap-3 rounded-2xl bg-success/10 border border-success/25 px-4 py-3">
            <ShieldCheck size={18} className="text-success shrink-0 mt-0.5" />
            <div className="leading-tight min-w-0">
              <p className="text-sm font-medium">{t("mfa.on")}</p>
              <p className="text-xs text-default-500 mt-1">
                {status.enabled_at
                  ? t("mfa.enabledSince", {
                      date: format(new Date(status.enabled_at), "PP", { locale: dateFnsLocale() }),
                    })
                  : t("mfa.enabled")}
              </p>
              <div className="mt-1">{codesLeftLine}</div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {regenerateButton}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              startContent={<ShieldOff size={12} />}
              className="font-medium text-danger"
              onPress={() => setDisableOpen(true)}
            >
              {t("mfa.turnOff")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-default-500 leading-relaxed">
              {t("mfa.offHint")}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              startContent={<ShieldCheck size={14} />}
              className="font-medium shrink-0"
              onPress={() => setSetupOpen(true)}
            >
              {t("mfa.setUp")}
            </Button>
          </div>
          {codesLeftLine && (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              {codesLeftLine}
              {regenerateButton}
            </div>
          )}
        </div>
      )}

      <MfaSetupModal
        isOpen={setupOpen}
        onClose={() => setSetupOpen(false)}
        onEnabled={() => void refreshAll()}
      />

      <MfaChallengeModal
        isOpen={disableOpen}
        onClose={() => setDisableOpen(false)}
        title={t("mfa.disableTitle")}
        context={account}
        // The passkeys go on protecting the account, if it has any.
        description={t(
          !passkeys.isSuccess
            ? "mfa.disableBodyUnknown"
            : passkeys.data.length > 0
              ? "mfa.disableBodyPasskeys"
              : "mfa.disableBody",
        )}
        submitLabel={t("mfa.turnOff")}
        submitVariant="danger"
        onProof={(proof) => disableMutation.mutateAsync(proof)}
      />

      <MfaChallengeModal
        isOpen={regenOpen}
        onClose={() => setRegenOpen(false)}
        title={t("mfa.regenTitle")}
        context={account}
        description={t("mfa.regenBody")}
        factorOnly
        submitLabel={t("mfa.generate")}
        onProof={async (proof) => {
          await regenMutation.mutateAsync(proof);
        }}
      />

      <RecoveryCodesModal
        codes={newCodes}
        title={t("mfa.newCodesTitle")}
        context={account}
        onDone={() => setNewCodes(null)}
      />
    </ModalSection>
  );
}
