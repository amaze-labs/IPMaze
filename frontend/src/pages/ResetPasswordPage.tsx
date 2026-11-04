import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Eye, EyeOff } from "lucide-react";

import { ApiError } from "@/api/client";
import { confirmPasswordReset, getPasswordPolicy } from "@/api/endpoints/auth";
import { allOk, checkPassword } from "@/auth/passwordPolicy";
import { AuthShell, authButton, authCard } from "@/components/auth/AuthShell";
import { PasswordChecklist } from "@/components/auth/PasswordChecklist";
import { Button, buttonClass } from "@/components/ui/Button";
import { TextInput, fieldLabel } from "@/components/ui/fields";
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
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  const policyQuery = useQuery({
    queryKey: ["password-policy"],
    queryFn: getPasswordPolicy,
    staleTime: 5 * 60 * 1000,
  });
  const policyChecks = policyQuery.data
    ? checkPassword(password, policyQuery.data)
    : [];
  const policySatisfied = !policyQuery.data || allOk(policyChecks);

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
        const inner = (err.detail as { detail?: unknown } | undefined)?.detail;
        if (
          inner &&
          typeof inner === "object" &&
          Array.isArray((inner as { errors?: unknown }).errors)
        ) {
          setError((inner as { errors: string[] }).errors.join(". "));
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
                link: <Link to="/forgot-password" className="text-link hover:underline" />,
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
            <div>
              <label htmlFor="rp-password" className={fieldLabel}>
                {t("fields.newPassword")}
              </label>
              <TextInput
                id="rp-password"
                aria-label={t("fields.newPassword")}
                type={showPw ? "text" : "password"}
                value={password}
                onValueChange={setPassword}
                isRequired
                autoFocus
                endContent={
                  <button
                    type="button"
                    onClick={() => setShowPw((v) => !v)}
                    className="text-default-400 hover:text-default-200 transition-colors"
                    aria-label={showPw ? t("password.hide") : t("password.show")}>
                    {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                }
              />
              <PasswordChecklist
                checks={policyChecks}
                breachCheck={!!policyQuery.data?.breach_check_enabled}
              />
            </div>

            <div>
              <label htmlFor="rp-confirm" className={fieldLabel}>
                {t("fields.confirmPassword")}
              </label>
              <TextInput
                id="rp-confirm"
                aria-label={t("fields.confirmPassword")}
                type={showPw ? "text" : "password"}
                value={confirm}
                onValueChange={setConfirm}
                isRequired
              />
            </div>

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
              isDisabled={!policySatisfied}
              endContent={!submitting && <ArrowRight size={16} />}>
              {t("reset.submit")}
            </Button>
          </div>
        </form>
      )}
    </AuthShell>
  );
}
