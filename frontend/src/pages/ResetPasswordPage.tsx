import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowRight } from "lucide-react";

import { ApiError } from "@/api/client";
import { confirmPasswordReset } from "@/api/endpoints/auth";
import { usePasswordPolicy } from "@/auth/passwordPolicy";
import { AuthShell, authButton, authCard } from "@/components/auth/AuthShell";
import { NewPasswordFields } from "@/components/auth/PasswordFields";
import { Button, buttonClass } from "@/components/ui/Button";
import { usePageTitle } from "@/lib/pageTitle";

/** The page behind the emailed link (`/reset-password?token=…`). Same
 *  password rules as registration; on success every other session of the
 *  account has been logged out by the backend. */
export function ResetPasswordPage() {
  const { t } = useTranslation("auth");
  usePageTitle(t("reset.pageTitle"));
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  const policy = usePasswordPolicy(password);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError(t("password.mismatch"));
      return;
    }
    setSubmitting(true);
    try {
      await confirmPasswordReset(token, password);
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) {
        // The policy's rules, already in the user's language (#332).
        if (err.code === "password_policy") {
          setError(err.message);
        } else {
          setError(t("reset.invalidLink"));
        }
      } else if (err instanceof ApiError && err.status === 404) {
        setError(t("reset.notEnabled"));
      } else {
        setError(err instanceof Error ? err.message : t("reset.failed"));
      }
    } finally {
      setSubmitting(false);
    }
  }

  const backToLogin = (
    <Link
      to="/login"
      className={buttonClass(
        { variant: "primary", size: "lg", fullWidth: true },
        authButton,
      )}
    >
      <ArrowLeft size={16} />
      {t("goToSignIn")}
    </Link>
  );

  return (
    <AuthShell
      title={t("reset.title")}
      subtitle={t("reset.subtitle")}
    >
      {!token ? (
        <div className={`${authCard} space-y-5`}>
          <p className="text-sm text-default-500 leading-relaxed text-center">
            <Trans
              t={t}
              i18nKey="reset.missingToken"
              components={{
                anchor: <Link to="/forgot-password" className="text-link hover:underline" />,
              }}
            />
          </p>
          {backToLogin}
        </div>
      ) : done ? (
        <div className={`${authCard} space-y-5 animate-fade-in`}>
          <p className="text-sm text-default-500 leading-relaxed text-center">
            {t("reset.done")}
          </p>
          {backToLogin}
        </div>
      ) : (
        <form onSubmit={onSubmit} className={authCard}>
          <div className="space-y-5">
            <NewPasswordFields
              id="rp"
              label={t("fields.newPassword")}
              password={password}
              onPasswordChange={setPassword}
              confirm={confirm}
              onConfirmChange={setConfirm}
              policy={policy}
              autoFocus
            />

            {error && (
              <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger animate-fade-in">
                {error}
              </div>
            )}

            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              className={authButton}
              isLoading={submitting}
              isDisabled={!policy.satisfied}
              endContent={!submitting && <ArrowRight size={16} />}>
              {t("reset.submit")}
            </Button>
          </div>
        </form>
      )}
    </AuthShell>
  );
}
