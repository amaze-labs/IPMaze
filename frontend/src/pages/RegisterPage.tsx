import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Eye, EyeOff } from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import { ApiError } from "@/api/client";
import { getPasswordPolicy } from "@/api/endpoints/auth";
import { allOk, checkPassword } from "@/auth/passwordPolicy";
import {
  AuthConnecting,
  AuthShell,
  authButton,
  authCard,
} from "@/components/auth/AuthShell";
import { PasswordChecklist } from "@/components/auth/PasswordChecklist";
import { Button, buttonClass } from "@/components/ui/Button";
import { TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { usePageTitle } from "@/lib/pageTitle";

export function RegisterPage() {
  const { t } = useTranslation("auth");
  usePageTitle(t("register.pageTitle"));
  const { register, config } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Backend-driven password policy. The query has no `enabled` guard
  // because we want the checklist visible as soon as the page loads —
  // the response is small and the endpoint is public.
  const policyQuery = useQuery({
    queryKey: ["password-policy"],
    queryFn: getPasswordPolicy,
    staleTime: 5 * 60 * 1000,
  });
  const policyChecks = policyQuery.data
    ? checkPassword(password, policyQuery.data)
    : [];
  // While the policy is in flight we don't gate — the backend is the
  // source of truth, so we never block the user on a slow probe.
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
      await register(
        username,
        password,
        fullName || undefined,
        email.trim() || undefined,
      );
      navigate("/", { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) {
        // 400s here are either "username already taken" (detail: string)
        // or a password-policy rejection (detail: {message, errors:[]}).
        // The presence of an `errors` array on the inner detail
        // distinguishes the two.
        const inner = (err.detail as { detail?: unknown } | undefined)?.detail;
        if (
          inner &&
          typeof inner === "object" &&
          Array.isArray((inner as { errors?: unknown }).errors)
        ) {
          setError((inner as { errors: string[] }).errors.join(". "));
        } else {
          setError(t("register.usernameTaken"));
        }
      } else if (err instanceof ApiError && err.status === 422) {
        setError(t("register.invalidEmail"));
      } else {
        setError(err instanceof Error ? err.message : t("register.failed"));
      }
    } finally {
      setSubmitting(false);
    }
  }

  const title = t("register.title");
  const subtitle = t("register.subtitle");

  // Until the config arrives we keep the page blank rather than render a
  // form that may turn out to be disabled. AuthContext keeps `config`
  // at null on fetch failure (no silent fallback), so this spinner is
  // also the "backend unreachable" state.
  if (!config) return <AuthConnecting label={t("connecting")} />;

  if (config.mode === "oidc" || !config.registration_enabled) {
    return (
      <AuthShell title={title} subtitle={subtitle}>
        <div className={`${authCard} space-y-5`}>
          <p className="text-sm text-default-500 leading-relaxed text-center">
            {config.mode === "oidc"
              ? t("register.oidcManaged")
              : t("register.disabled")}
          </p>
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
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell title={title} subtitle={subtitle}>
      <form onSubmit={onSubmit} className={authCard}>
        <div className="space-y-5">
          <div>
            <label htmlFor="reg-username" className={fieldLabel}>
              {t("fields.username")}
            </label>
            <TextInput
              id="reg-username"
              aria-label={t("fields.username")}
              value={username}
              onValueChange={setUsername}
              isRequired
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck="false"
            />
          </div>

          <div>
            <label htmlFor="reg-fullname" className={fieldLabel}>
              <Trans
                t={t}
                i18nKey="fields.fullNameOptional"
                components={{ suffix: <span className={fieldLabelSuffix} /> }}
              />
            </label>
            <TextInput
              id="reg-fullname"
              aria-label={t("fields.fullName")}
              value={fullName}
              onValueChange={setFullName}
            />
          </div>

          <div>
            <label htmlFor="reg-email" className={fieldLabel}>
              <Trans
                t={t}
                i18nKey="fields.emailOptional"
                components={{ suffix: <span className={fieldLabelSuffix} /> }}
              />
            </label>
            <TextInput
              id="reg-email"
              aria-label={t("fields.email")}
              type="email"
              value={email}
              onValueChange={setEmail}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck="false"
            />
          </div>

          <div>
            <label htmlFor="reg-password" className={fieldLabel}>
              {t("fields.password")}
            </label>
            <TextInput
              id="reg-password"
              aria-label={t("fields.password")}
              type={showPw ? "text" : "password"}
              value={password}
              onValueChange={setPassword}
              isRequired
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
            <label htmlFor="reg-confirm" className={fieldLabel}>
              {t("fields.confirmPassword")}
            </label>
            <TextInput
              id="reg-confirm"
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
            {t("register.submit")}
          </Button>
        </div>
      </form>

      <p className="text-center text-xs text-default-400 mt-7">
        <Trans
          t={t}
          i18nKey="register.haveAccount"
          components={{
            link: (
              <Link
                to="/login"
                className="text-link hover:underline font-medium transition-colors"
              />
            ),
          }}
        />
      </p>
    </AuthShell>
  );
}
