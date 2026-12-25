import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { KeyRound } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ApiError } from "@/api/client";
import { getPasskeyProofOptions, type IdentityProof } from "@/api/endpoints/passkeys";
import { codeInputClassName, fieldLabel } from "@/components/settings/mfaStyles";
import { Button } from "@/components/ui/Button";
import { TextInput } from "@/components/ui/fields";
import { ModalBody, ModalError, ModalFooter } from "@/components/ui/Modal";
import i18n from "@/i18n";
import { useSignInMethods } from "@/lib/useSignInMethods";
import { getPasskey, PasskeyCancelled, PasskeyRefused } from "@/lib/webauthn";

/** What went wrong with a proof or a passkey, as a sentence. Any other message
 *  is the browser's, in English. */
export function proofErrorText(err: unknown): string {
  if (err instanceof ApiError && err.status === 429) return i18n.t("settings:mfa.tooManyAttempts");
  if (err instanceof ApiError || err instanceof PasskeyRefused) {
    return /[.!?]$/.test(err.message) ? err.message : `${err.message}.`;
  }
  return i18n.t("common:errors.generic");
}

interface IdentityProofFormProps {
  /** What is about to happen. */
  description: ReactNode;
  /** A code of the authenticator app or a passkey, nothing else: new recovery
   *  codes can't be had with an old one. */
  factorOnly?: boolean;
  submitLabel: string;
  submitVariant?: "primary" | "danger";
  /** An error to start with, from the step that came back here. */
  initialError?: string | null;
  /** The dialog can't be closed now: Cancel is off too. */
  isLocked?: boolean;
  onCancel: () => void;
  /** Does what the proof is for. Throw to show the error here. */
  onProof: (proof: IdentityProof) => Promise<void>;
}

/**
 * "Confirm it's you", the body and the footer of a dialog: every change to how
 * the account signs in asks through this one form. The passkey comes first when
 * the account has one usable here; the password, with a code when the account
 * has a strong factor, is one click away, because this device may not have it.
 * Password and code are two steps, as at sign-in: a password manager fills in
 * one field at a time.
 */
export function IdentityProofForm({
  description,
  factorOnly = false,
  submitLabel,
  submitVariant = "primary",
  initialError = null,
  isLocked = false,
  onCancel,
  onProof,
}: IdentityProofFormProps) {
  const { t } = useTranslation(["settings", "common"]);
  const id = useId();
  const {
    mfa,
    passkeys,
    isKnown,
    codesLeft,
    hasUsablePasskey,
    canUsePasskey,
    hasTotp,
    hasStrongFactor,
    refreshAll,
  } = useSignInMethods();
  const [withPasskey, setWithPasskey] = useState(canUsePasskey);
  const [password, setPassword] = useState("");
  // The API took the password, and wants a code with it.
  const [passwordAccepted, setPasswordAccepted] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState(initialError);
  const [unused, setUnused] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // A passkey used after the dialog is gone must not do anything.
  const prompt = useRef<AbortController>(null);
  useEffect(() => () => prompt.current?.abort(), []);

  const asksCode = factorOnly || passwordAccepted;
  const allowsRecoveryCode = !factorOnly;
  const canSubmit = withPasskey || (asksCode ? code.trim().length > 0 : password.length > 0);
  // What the button does is what was asked for, not the next step.
  const isLastStep = withPasskey || asksCode || !hasStrongFactor;
  // With no authenticator app and no password to ask for, the passkey is alone.
  const hasOtherWay = canUsePasskey && (!factorOnly || hasTotp);
  // Only a passkey would do, and none can be used here: there is nothing to
  // fill in that the API would take.
  const onlyPasskey = !hasTotp && (factorOnly || (!!passkeys.data?.length && codesLeft === 0));
  const isStuck = isKnown && onlyPasskey && !canUsePasskey;

  // Off only once it's known to be: until then the field takes both kinds.
  const mayHaveTotp = hasTotp || !mfa.isSuccess;
  const codeLabel = !allowsRecoveryCode
    ? t("mfa.challenge.code")
    : mayHaveTotp
      ? t("mfa.challenge.codeOrRecovery")
      : t("mfa.challenge.recoveryCode");

  const submit = async () => {
    setError(null);
    setUnused(false);
    setSubmitting(true);
    try {
      if (withPasskey) {
        prompt.current = new AbortController();
        const passkey = await getPasskey(await getPasskeyProofOptions(), prompt.current.signal);
        await onProof({ passkey });
      } else {
        await onProof({
          ...(!factorOnly && { password }),
          ...(asksCode && { code: code.trim() }),
        });
      }
    } catch (err) {
      if (err instanceof PasskeyCancelled) {
        setUnused(true);
      } else if (err instanceof ApiError && err.code === "factor_proof_required") {
        // The password is right: on to the code.
        setPasswordAccepted(true);
        // The account got its strong factor elsewhere: read which one.
        if (!hasStrongFactor) void refreshAll();
      } else {
        setError(proofErrorText(err));
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (isStuck) {
    return (
      <>
        <ModalBody className="py-5">
          <p className="text-xs text-default-500 leading-relaxed">{description}</p>
          <p className="text-sm leading-relaxed">
            {t(hasUsablePasskey ? "proof.otherBrowser" : "proof.noWay")}
          </p>
          <ModalError>{error}</ModalError>
        </ModalBody>
        <ModalFooter>
          <Button variant="outline" isDisabled={isLocked} onPress={onCancel}>
            {t("common:actions.close")}
          </Button>
        </ModalFooter>
      </>
    );
  }

  return (
    <>
      <ModalBody className="py-5">
        <form
          id={id}
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSubmit && !submitting) void submit();
          }}
        >
          <p className="text-xs text-default-500 leading-relaxed">{description}</p>
          {!withPasskey && !asksCode && (
            <div>
              <label htmlFor={`${id}-password`} className={fieldLabel}>
                {t("mfa.challenge.password")}
              </label>
              <TextInput
                id={`${id}-password`}
                aria-label={t("mfa.challenge.password")}
                type="password"
                value={password}
                onValueChange={setPassword}
                autoComplete="current-password"
                autoFocus
              />
            </div>
          )}
          {!withPasskey && asksCode && (
            <div>
              <label htmlFor={`${id}-code`} className={fieldLabel}>
                {codeLabel}
              </label>
              <TextInput
                id={`${id}-code`}
                aria-label={codeLabel}
                value={code}
                onValueChange={setCode}
                inputMode={allowsRecoveryCode ? "text" : "numeric"}
                autoComplete={mayHaveTotp ? "one-time-code" : "off"}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck="false"
                autoFocus
                placeholder={
                  !allowsRecoveryCode
                    ? "123456"
                    : mayHaveTotp
                      ? t("mfa.challenge.placeholderOrRecovery")
                      : "xxxxx-xxxxx-xxxxx"
                }
                inputClassName={codeInputClassName}
              />
            </div>
          )}
          {(withPasskey || hasOtherWay) && (
            <div>
              {hasOtherWay && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setWithPasskey((v) => !v);
                    setPasswordAccepted(false);
                    setError(null);
                    setUnused(false);
                  }}
                  className="text-xs text-link hover:underline disabled:opacity-50"
                >
                  {!withPasskey
                    ? t("proof.passkeyInstead")
                    : factorOnly
                      ? t("proof.codeInstead")
                      : t("proof.passwordInstead")}
                </button>
              )}
              {/* Always there: a status added with its text may not be read out. */}
              <div role="status">
                {unused && <p className="mt-3 text-xs text-default-500">{t("proof.passkeyUnused")}</p>}
              </div>
            </div>
          )}
          <ModalError>{error}</ModalError>
        </form>
      </ModalBody>
      <ModalFooter>
        <Button variant="outline" isDisabled={isLocked} onPress={onCancel}>
          {t("common:actions.cancel")}
        </Button>
        <Button
          type="submit"
          form={id}
          variant={isLastStep ? submitVariant : "primary"}
          startContent={withPasskey ? <KeyRound size={16} /> : undefined}
          isLoading={submitting}
          isDisabled={!canSubmit}
        >
          {withPasskey
            ? t("proof.passkeyButton")
            : isLastStep
              ? submitLabel
              : t("mfa.setup.continue")}
        </Button>
      </ModalFooter>
    </>
  );
}
