import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ApiError } from "@/api/client";
import { codeInputClassName, fieldLabel } from "@/components/settings/mfaStyles";
import { Button } from "@/components/ui/Button";
import { TextInput } from "@/components/ui/fields";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader } from "@/components/ui/Modal";

interface MfaChallengeModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  /** The muted line under the title: what the action applies to. */
  context?: ReactNode;
  description: ReactNode;
  /** Ask for the account password as well (turning MFA off does). */
  needsPassword?: boolean;
  /** Whether a recovery code is accepted in place of an authenticator code. */
  allowRecoveryCode?: boolean;
  submitLabel: string;
  submitColor?: "primary" | "danger";
  /** Resolve to close; throw to show the error inline. */
  onSubmit: (password: string, code: string) => Promise<void>;
}

// The 403 (#455: never a 401 while signed in) carried the backend's own
// sentence ("Password is incorrect" / "Invalid code"), not apiFetch's fallback.
const hasDetail = (err: ApiError) =>
  typeof (err.detail as { detail?: unknown } | undefined)?.detail === "string";

/** A small "prove it's you" modal: optional password + a code. Used to turn
 *  MFA off and to regenerate recovery codes. */
export function MfaChallengeModal({
  isOpen,
  onClose,
  title,
  context,
  description,
  needsPassword = false,
  allowRecoveryCode = false,
  submitLabel,
  submitColor = "primary",
  onSubmit,
}: MfaChallengeModalProps) {
  const { t } = useTranslation(["settings", "common"]);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setPassword("");
      setCode("");
      setError(null);
      setSubmitting(false);
    }
  }, [isOpen]);

  const submit = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit(password, code.trim());
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError(t("mfa.tooManyAttempts"));
      } else if (
        err instanceof ApiError &&
        (err.code === "mfa_password_incorrect" || err.code === "mfa_invalid_code")
      ) {
        // The backend says which one: "Password is incorrect" / "Invalid code".
        setError(hasDetail(err) ? `${err.message}.` : t("mfa.challenge.invalidCode"));
      } else {
        setError(err instanceof Error ? err.message : t("common:errors.generic"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit = code.trim().length > 0 && (!needsPassword || password.length > 0);

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="sm"
      fit
    >
      {(close) => (
        <>
          <ModalHeader title={title} context={context} />
          <ModalBody className="py-5">
            <form
              id="mfa-challenge-form"
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (canSubmit) void submit();
              }}
            >
              <p className="text-xs text-default-500 leading-relaxed">
                {description}
              </p>
              {needsPassword && (
                <div>
                  <label htmlFor="mfa-challenge-password" className={fieldLabel}>
                    {t("mfa.challenge.password")}
                  </label>
                  <TextInput
                    id="mfa-challenge-password"
                    aria-label={t("mfa.challenge.password")}
                    type="password"
                    value={password}
                    onValueChange={setPassword}
                    autoComplete="current-password"
                    autoFocus
                  />
                </div>
              )}
              <div>
                <label htmlFor="mfa-challenge-code" className={fieldLabel}>
                  {allowRecoveryCode ? t("mfa.challenge.codeOrRecovery") : t("mfa.challenge.code")}
                </label>
                <TextInput
                  id="mfa-challenge-code"
                  aria-label={t("mfa.challenge.codeAria")}
                  value={code}
                  onValueChange={setCode}
                  inputMode={allowRecoveryCode ? "text" : "numeric"}
                  autoComplete="one-time-code"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck="false"
                  autoFocus={!needsPassword}
                  placeholder={allowRecoveryCode ? t("mfa.challenge.placeholderOrRecovery") : "123456"}
                  inputClassName={codeInputClassName}
                />
              </div>
              <ModalError>{error}</ModalError>
            </form>
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="submit"
              form="mfa-challenge-form"
              variant={submitColor}
              isLoading={submitting}
              isDisabled={!canSubmit}
            >
              {submitLabel}
            </Button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
