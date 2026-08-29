import { useEffect, useState } from "react";
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import { QRCodeSVG } from "qrcode.react";

import { ApiError } from "@/api/client";
import { enableMfa, setupMfa, type MfaSetup } from "@/api/endpoints/mfa";
import { RecoveryCodes } from "@/components/settings/RecoveryCodes";
import {
  codeInputClassNames,
  fieldLabel,
  inputClassNames,
  modalClassNames,
} from "@/components/settings/mfaStyles";

interface MfaSetupModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Fired once MFA is actually on (after the code is confirmed). */
  onEnabled: () => void;
}

type Step = "password" | "scan" | "codes";

const STEP_LABEL: Record<Step, string> = {
  password: "Step 1 of 3 · Confirm it's you",
  scan: "Step 2 of 3 · Scan the code",
  codes: "Step 3 of 3 · Save your recovery codes",
};

/** Enrolment flow: password → QR + first code → recovery codes. */
export function MfaSetupModal({ isOpen, onClose, onEnabled }: MfaSetupModalProps) {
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
      if (err instanceof ApiError && err.status === 401) {
        setError("Password is incorrect.");
      } else if (err instanceof ApiError && err.status === 429) {
        setError("Too many attempts. Wait a minute and try again.");
      } else {
        setError(err instanceof Error ? err.message : "Could not start setup.");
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
      if (err instanceof ApiError && err.status === 401) {
        setError("That code isn't valid. Codes change every 30 seconds — try the current one.");
      } else if (err instanceof ApiError && err.status === 429) {
        setError("Too many attempts. Wait a minute and try again.");
      } else {
        setError(err instanceof Error ? err.message : "Could not enable two-factor authentication.");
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
      backdrop="blur"
      size="md"
      placement="center"
      scrollBehavior="inside"
      // Step 3 shows the recovery codes once: no click-away, no Esc.
      isDismissable={step !== "codes"}
      isKeyboardDismissDisabled={step === "codes"}
      hideCloseButton={step === "codes"}
      classNames={modalClassNames}
    >
      <ModalContent>
        {(close) => (
          <>
            <ModalHeader className="flex flex-col gap-0.5 pb-4">
              <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
                {STEP_LABEL[step]}
              </span>
              <span className="text-xl font-semibold tracking-tight leading-tight">
                Two-factor authentication
              </span>
            </ModalHeader>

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
                    You'll need an authenticator app (Google Authenticator,
                    Authy, 1Password, Bitwarden…). After setup, signing in asks
                    for a 6-digit code from the app on top of your password.
                  </p>
                  <div>
                    <label htmlFor="mfa-setup-password" className={fieldLabel}>
                      Current password
                    </label>
                    <Input
                      id="mfa-setup-password"
                      aria-label="Current password"
                      type="password"
                      value={password}
                      onValueChange={setPassword}
                      variant="bordered"
                      radius="md"
                      autoComplete="current-password"
                      autoFocus
                      classNames={inputClassNames}
                    />
                  </div>
                  {error && (
                    <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                      {error}
                    </div>
                  )}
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
                    <div className="bg-white p-4 rounded-2xl shadow-glow-sm ring-inner-soft">
                      <QRCodeSVG
                        value={setup.otpauth_uri}
                        size={176}
                        level="M"
                        marginSize={0}
                        aria-label="Authenticator enrolment QR code"
                      />
                    </div>
                    <p className="text-xs text-default-500 text-center leading-relaxed max-w-xs">
                      Scan with your authenticator app, then enter the code it
                      shows.
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowSecret((v) => !v)}
                      className="text-[11px] text-primary-300 hover:text-primary-200 transition-colors"
                    >
                      {showSecret ? "Hide setup key" : "Can't scan? Show the setup key"}
                    </button>
                    {showSecret && (
                      <code className="block w-full text-center text-xs font-mono tracking-wider break-all rounded-lg bg-foreground/[0.04] border border-foreground/[0.08] px-3 py-2 select-all">
                        {setup.secret}
                      </code>
                    )}
                  </div>
                  <div>
                    <label htmlFor="mfa-setup-code" className={fieldLabel}>
                      Code from the app
                    </label>
                    <Input
                      id="mfa-setup-code"
                      aria-label="Code from the app"
                      value={code}
                      onValueChange={setCode}
                      variant="bordered"
                      radius="md"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck="false"
                      placeholder="123456"
                      autoFocus
                      classNames={codeInputClassNames}
                    />
                  </div>
                  {error && (
                    <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                      {error}
                    </div>
                  )}
                </form>
              )}

              {step === "codes" && (
                <RecoveryCodes codes={recoveryCodes} onDone={onClose} />
              )}
            </ModalBody>

            {step !== "codes" && (
              <ModalFooter className="pt-4">
                <Button variant="light" className="!rounded-2xl" onPress={close}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  form="mfa-setup-form"
                  color="primary"
                  className="!rounded-2xl shadow-glow-sm font-medium"
                  isLoading={submitting}
                  isDisabled={step === "password" ? !password : !code.trim()}
                >
                  {step === "password" ? "Continue" : "Turn on"}
                </Button>
              </ModalFooter>
            )}
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
