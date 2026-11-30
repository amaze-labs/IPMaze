import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { useTranslation } from "react-i18next";

import { ApiError } from "@/api/client";
import { enableMfa, setupMfa, type MfaSetup } from "@/api/endpoints/mfa";
import { RecoveryCodes } from "@/components/settings/RecoveryCodes";
import { codeInputClassName, fieldLabel } from "@/components/settings/mfaStyles";
import { Button } from "@/components/ui/Button";
import { TextInput } from "@/components/ui/fields";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader } from "@/components/ui/Modal";

interface MfaSetupModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Fired once MFA is actually on (after the code is confirmed). */
  onEnabled: () => void;
}

type Step = "password" | "scan" | "codes";

/** Enrolment flow: password → QR + first code → recovery codes. */
export function MfaSetupModal({ isOpen, onClose, onEnabled }: MfaSetupModalProps) {
  const { t } = useTranslation(["settings", "common"]);
  const [step, setStep] = useState<Step>("password");
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<MfaSetup | null>(null);
  const [showSecret, setShowSecret] = useState(false);
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setStep("password");
      setPassword("");
      setSetup(null);
      setShowSecret(false);
      setCode("");
      setRecoveryCodes([]);
      setError(null);
      setSubmitting(false);
    }
  }, [isOpen]);

  const startSetup = async () => {
    setError(null);
    setSubmitting(true);
    try {
      setSetup(await setupMfa(password));
      setStep("scan");
    } catch (err) {
      if (err instanceof ApiError && err.code === "mfa_password_incorrect") {
        setError(t("mfa.setup.passwordIncorrect"));
      } else if (err instanceof ApiError && err.status === 429) {
        setError(t("mfa.tooManyAttempts"));
      } else {
        setError(err instanceof Error ? err.message : t("mfa.setup.startFailed"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const confirmCode = async () => {
    setError(null);
    setSubmitting(true);
    try {
      setRecoveryCodes(await enableMfa(code.trim()));
      setStep("codes");
      onEnabled();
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
      size="md"
      fit
      // Step 3 shows the recovery codes once: no click-away, no Esc.
      isDismissable={step !== "codes"}
      isKeyboardDismissDisabled={step === "codes"}
      hideCloseButton={step === "codes"}
    >
      {(close) => (
        <>
          <ModalHeader title={t("mfa.setup.title")} context={t(`mfa.setup.steps.${step}`)} />

          <ModalBody className="py-5">
            {step === "password" && (
              <form
                id="mfa-setup-form"
                className="space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (password) void startSetup();
                }}
              >
                <p className="text-xs text-default-500 leading-relaxed">
                  {t("mfa.setup.intro")}
                </p>
                <div>
                  <label htmlFor="mfa-setup-password" className={fieldLabel}>
                    {t("mfa.setup.currentPassword")}
                  </label>
                  <TextInput
                    id="mfa-setup-password"
                    aria-label={t("mfa.setup.currentPassword")}
                    type="password"
                    value={password}
                    onValueChange={setPassword}
                    autoComplete="current-password"
                    autoFocus
                  />
                </div>
                <ModalError>{error}</ModalError>
              </form>
            )}

            {step === "scan" && setup && (
              <form
                id="mfa-setup-form"
                className="space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (code.trim()) void confirmCode();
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

          {step !== "codes" && (
            <ModalFooter>
              <Button variant="outline" onPress={close}>
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                form="mfa-setup-form"
                variant="primary"
                isLoading={submitting}
                isDisabled={step === "password" ? !password : !code.trim()}
              >
                {step === "password" ? t("mfa.setup.continue") : t("mfa.setup.turnOn")}
              </Button>
            </ModalFooter>
          )}
        </>
      )}
    </Modal>
  );
}
