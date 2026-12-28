import { ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { useTranslation } from "react-i18next";

import { ApiError } from "@/api/client";
import { enableMfa, setupMfa, type MfaSetup } from "@/api/endpoints/mfa";
import { IdentityProofForm } from "@/components/settings/IdentityProofForm";
import { RecoveryCodes } from "@/components/settings/RecoveryCodes";
import { codeInputClassName, fieldLabel } from "@/components/settings/mfaStyles";
import { Button } from "@/components/ui/Button";
import { TextInput } from "@/components/ui/fields";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { useSignInMethods } from "@/lib/useSignInMethods";

interface MfaSetupModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Fired once MFA is actually on (after the code is confirmed). */
  onEnabled: () => void;
}

type Step = "proof" | "scan" | "codes";

/** Enrolment flow: who's asking → QR + first code → recovery codes. An account
 *  that has codes already, from its passkeys, keeps them: no last step. */
export function MfaSetupModal({ isOpen, onClose, onEnabled }: MfaSetupModalProps) {
  const { t } = useTranslation(["settings", "common"]);
  const [step, setStep] = useState<Step>("proof");
  const [setup, setSetup] = useState<MfaSetup | null>(null);
  const [showSecret, setShowSecret] = useState(false);
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const { codesLeft, refreshCodesLeft } = useSignInMethods();
  const steps = step === "codes" || !codesLeft ? 3 : 2;
  // The recovery codes are shown once: no click-away and no Esc with them on
  // screen, nor while the request that issues them is on its way.
  const locked = submitting || step === "codes";

  useEffect(() => {
    if (isOpen) {
      setStep("proof");
      setSetup(null);
      setShowSecret(false);
      setCode("");
      setRecoveryCodes([]);
      setError(null);
      setSubmitting(false);
    }
  }, [isOpen]);

  const confirmCode = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const codes = await enableMfa(code.trim());
      onEnabled();
      if (codes.length === 0) return onClose();
      setRecoveryCodes(codes);
      setStep("codes");
    } catch (err) {
      if (err instanceof ApiError && err.code === "mfa_invalid_code") {
        setError(t("mfa.setup.invalidCode"));
      } else if (err instanceof ApiError && err.status === 429) {
        setError(t("mfa.tooManyAttempts"));
      } else {
        setError(err instanceof Error ? err.message : t("mfa.setup.enableFailed"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="sm"
      fit
      isDismissable={!locked}
      isKeyboardDismissDisabled={locked}
      hideCloseButton={locked}
    >
      {(close) => (
        <>
          <ModalHeader icon={ShieldCheck} title={t("mfa.setup.title")} context={t(`mfa.setup.steps.${step}`, { steps })} />

          {step === "proof" ? (
            <IdentityProofForm
              description={t("mfa.setup.intro")}
              submitLabel={t("mfa.setup.continue")}
              onCancel={close}
              onProof={async (proof) => {
                try {
                  setSetup(await setupMfa(proof));
                  setStep("scan");
                } finally {
                  void refreshCodesLeft();
                }
              }}
            />
          ) : (
            <ModalBody className="py-5">
              {step === "scan" && setup && (
                <form
                  id="mfa-setup-form"
                  className="space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (code.trim() && !submitting) void confirmCode();
                  }}
                >
                  <div className="flex flex-col items-center gap-3">
                    {/* White ground on purpose — scanners assume dark modules
                        on light background (same as the Wi-Fi QR). */}
                    <div className="bg-white p-4 rounded-2xl ring-inner-soft">
                      <QRCodeSVG
                        value={setup.otpauth_uri}
                        size={176}
                        level="M"
                        marginSize={0}
                        aria-label={t("mfa.setup.qrLabel")}
                      />
                    </div>
                    <p className="text-xs text-default-500 text-center leading-relaxed max-w-xs">
                      {t("mfa.setup.scanHint")}
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowSecret((v) => !v)}
                      className="text-[11px] text-link hover:underline transition-colors"
                    >
                      {showSecret ? t("mfa.setup.hideKey") : t("mfa.setup.showKey")}
                    </button>
                    {showSecret && (
                      <code className="block w-full text-center text-xs font-mono tracking-wider break-all rounded-lg bg-foreground/[0.04] border border-foreground/[0.08] px-3 py-2 select-all">
                        {setup.secret}
                      </code>
                    )}
                  </div>
                  <div>
                    <label htmlFor="mfa-setup-code" className={fieldLabel}>
                      {t("mfa.setup.codeLabel")}
                    </label>
                    <TextInput
                      id="mfa-setup-code"
                      aria-label={t("mfa.setup.codeLabel")}
                      value={code}
                      onValueChange={setCode}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck="false"
                      placeholder="123456"
                      autoFocus
                      inputClassName={codeInputClassName}
                    />
                  </div>
                  <ModalError>{error}</ModalError>
                </form>
              )}

              {step === "codes" && (
                <RecoveryCodes codes={recoveryCodes} onDone={onClose} />
              )}
            </ModalBody>
          )}

          {step === "scan" && (
            <ModalFooter>
              <Button variant="outline" isDisabled={locked} onPress={close}>
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                form="mfa-setup-form"
                variant="primary"
                isLoading={submitting}
                isDisabled={!code.trim()}
              >
                {t("mfa.setup.turnOn")}
              </Button>
            </ModalFooter>
          )}
        </>
      )}
    </Modal>
  );
}
