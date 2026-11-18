import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Eye, EyeOff } from "lucide-react";

import type { usePasswordPolicy } from "@/auth/passwordPolicy";
import { PasswordChecklist } from "@/components/auth/PasswordChecklist";
import { TextInput, fieldLabel } from "@/components/ui/fields";

/** The eye at the end of a password field: shows or hides what is typed. */
export function RevealPasswordButton({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  const { t } = useTranslation("auth");
  return (
    <button
      type="button"
      onClick={onToggle}
      className="text-default-400 hover:text-default-200 transition-colors"
      aria-label={shown ? t("password.hide") : t("password.show")}
    >
      {shown ? <EyeOff size={16} /> : <Eye size={16} />}
    </button>
  );
}

/** A new password and its confirmation, with the live policy checklist:
 *  registration, invitation sign-up and password reset. The caller owns the
 *  values and gates its submit on `policy.satisfied` and the match. */
export function NewPasswordFields({
  id,
  label,
  password,
  onPasswordChange,
  confirm,
  onConfirmChange,
  policy,
  autoFocus,
}: {
  /** Prefix of the two inputs' ids. */
  id: string;
  label: string;
  password: string;
  onPasswordChange: (v: string) => void;
  confirm: string;
  onConfirmChange: (v: string) => void;
  policy: ReturnType<typeof usePasswordPolicy>;
  autoFocus?: boolean;
}) {
  const { t } = useTranslation("auth");
  const [shown, setShown] = useState(false);
  const type = shown ? "text" : "password";
  return (
    <>
      <div>
        <label htmlFor={`${id}-password`} className={fieldLabel}>
          {label}
        </label>
        <TextInput
          id={`${id}-password`}
          aria-label={label}
          type={type}
          value={password}
          onValueChange={onPasswordChange}
          isRequired
          autoFocus={autoFocus}
          autoComplete="new-password"
          endContent={<RevealPasswordButton shown={shown} onToggle={() => setShown((v) => !v)} />}
        />
        <PasswordChecklist checks={policy.checks} breachCheck={policy.breachCheck} />
      </div>

      <div>
        <label htmlFor={`${id}-confirm`} className={fieldLabel}>
          {t("fields.confirmPassword")}
        </label>
        <TextInput
          id={`${id}-confirm`}
          aria-label={t("fields.confirmPassword")}
          type={type}
          value={confirm}
          onValueChange={onConfirmChange}
          isRequired
          autoComplete="new-password"
        />
      </div>
    </>
  );
}
