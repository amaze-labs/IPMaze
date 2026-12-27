import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "@heroui/react";
import { ArrowLeft, ArrowRight } from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import { ApiError } from "@/api/client";
import { usePasswordPolicy } from "@/auth/passwordPolicy";
import {
  AuthConnecting,
  AuthShell,
  authButton,
  authCard,
} from "@/components/auth/AuthShell";
import { NewPasswordFields } from "@/components/auth/PasswordFields";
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
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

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
      await register(
        username,
        password,
        fullName || undefined,
        email.trim() || undefined,
      );
      // Where an email is required the app says it in its place (RequireEmail).
      if (email.trim() && config?.email_confirmation_enabled && !config.email_required) {
        toast.info(t("register.confirmEmail", { email: email.trim() }));
      }
      navigate("/", { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) {
        // 400s here are either "username already taken" (detail: string)
        // or a password-policy rejection (detail: {message, errors:[]}).
        // The presence of an `errors` array on the inner detail
        // distinguishes the two.
        // The policy's rules, already in the user's language (#332).
        if (err.code === "password_policy") {
          setError(err.message);
        } else {
          setError(t("register.usernameTaken"));
        }
      } else if (err instanceof ApiError && err.status === 422) {
        setError(err.code === "email_required" ? err.message : t("register.invalidEmail"));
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
      <AuthShell title={title} subtitle={subtitle} showAbout>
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
    <AuthShell title={title} subtitle={subtitle} showAbout>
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
              {config.email_required ? (
                t("fields.email")
              ) : (
                <Trans
                  t={t}
                  i18nKey="fields.emailOptional"
                  components={{ suffix: <span className={fieldLabelSuffix} /> }}
                />
              )}
            </label>
            <TextInput
              id="reg-email"
              aria-label={t("fields.email")}
              type="email"
              value={email}
              onValueChange={setEmail}
              isRequired={config.email_required}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck="false"
            />
          </div>

          <NewPasswordFields
            id="reg"
            label={t("fields.password")}
            password={password}
            onPasswordChange={setPassword}
            confirm={confirm}
            onConfirmChange={setConfirm}
            policy={policy}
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
            {t("register.submit")}
          </Button>
        </div>
      </form>

      <p className="text-center text-xs text-default-400 mt-7">
        <Trans
          t={t}
          i18nKey="register.haveAccount"
          components={{
            anchor: (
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
