import { useEffect, useState, type ReactNode } from "react";
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";

import { ApiError } from "@/api/client";
import {
  codeInputClassNames,
  fieldLabel,
  inputClassNames,
  modalClassNames,
} from "@/components/settings/mfaStyles";

interface MfaChallengeModalProps {
  isOpen: boolean;
  onClose: () => void;
  eyebrow: string;
  title: string;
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

/** A small "prove it's you" modal: optional password + a code. Used to turn
 *  MFA off and to regenerate recovery codes. */
export function MfaChallengeModal({
  isOpen,
  onClose,
  eyebrow,
  title,
  description,
  needsPassword = false,
  allowRecoveryCode = false,
  submitLabel,
  submitColor = "primary",
  onSubmit,
}: MfaChallengeModalProps) {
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
        setError("Too many attempts. Wait a minute and try again.");
      } else if (err instanceof ApiError && err.status === 401) {
        // The backend says which one: "Password is incorrect" / "Invalid code".
        setError(err.message === "Unauthorized" ? "Invalid code." : `${err.message}.`);
      } else {
        setError(err instanceof Error ? err.message : "Something went wrong.");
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
      backdrop="blur"
      size="sm"
      placement="center"
      classNames={modalClassNames}
    >
      <ModalContent>
        {(close) => (
          <>
            <ModalHeader className="flex flex-col gap-0.5 pb-4">
              <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
                {eyebrow}
              </span>
              <span className="text-xl font-semibold tracking-tight leading-tight">
                {title}
              </span>
            </ModalHeader>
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
                      Password
                    </label>
                    <Input
                      id="mfa-challenge-password"
                      aria-label="Password"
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
                )}
                <div>
                  <label htmlFor="mfa-challenge-code" className={fieldLabel}>
                    {allowRecoveryCode ? "Authenticator or recovery code" : "Authenticator code"}
                  </label>
                  <Input
                    id="mfa-challenge-code"
                    aria-label="Code"
                    value={code}
                    onValueChange={setCode}
                    variant="bordered"
                    radius="md"
                    inputMode={allowRecoveryCode ? "text" : "numeric"}
                    autoComplete="one-time-code"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck="false"
                    autoFocus={!needsPassword}
                    placeholder={allowRecoveryCode ? "123456 or xxxxx-xxxxx" : "123456"}
                    classNames={codeInputClassNames}
                  />
                </div>
                {error && (
                  <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                    {error}
                  </div>
                )}
              </form>
            </ModalBody>
            <ModalFooter className="pt-4">
              <Button variant="light" className="!rounded-2xl" onPress={close}>
                Cancel
              </Button>
              <Button
                type="submit"
                form="mfa-challenge-form"
                color={submitColor}
                className="!rounded-2xl font-medium"
                isLoading={submitting}
                isDisabled={!canSubmit}
              >
                {submitLabel}
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
