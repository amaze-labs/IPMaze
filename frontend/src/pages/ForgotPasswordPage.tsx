import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { ArrowLeft, ArrowRight, MailCheck } from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import { requestPasswordReset } from "@/api/endpoints/auth";
import {
  AuthShell,
  authButton,
  authButtonPlain,
  authCard,
} from "@/components/auth/AuthShell";
import { Button, buttonClass } from "@/components/ui/Button";
import { TextInput, fieldLabel } from "@/components/ui/fields";
import { usePageTitle } from "@/lib/pageTitle";

/** "Forgot password?" — asks for an email or username and always ends on
 *  the same neutral message: the backend never says whether an account
 *  matched, and neither do we. */
export function ForgotPasswordPage() {
  const { t } = useTranslation("auth");
  usePageTitle(t("forgot.pageTitle"));
  const { config } = useAuth();
  const [identifier, setIdentifier] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await requestPasswordReset(identifier.trim());
      setDone(true);
    } catch (err) {
      setError(
        err instanceof Error && /429/.test(err.message)
          ? t("forgot.tooManyAttempts")
          : t("forgot.sendFailed"),
      );
    } finally {
      setSubmitting(false);
    }
  }

  // Three states, one subtitle each, so the line under the title never
  // contradicts the card (#172). While the config is still unknown the
  // subtitle promises nothing either way.
  const oidc = config?.mode === "oidc";
  const unavailable =
    config && (config.mode !== "local" || !config.password_reset_enabled);
  const subtitle = !config
    ? t("forgot.subtitle.unknown")
    : oidc
      ? t("forgot.subtitle.oidc")
      : unavailable
        ? t("forgot.subtitle.unavailable")
        : t("forgot.subtitle.ready");

  return (
    <AuthShell title={t("forgot.title")} subtitle={subtitle}>
      {unavailable ? (
        <div className={`${authCard} space-y-5`}>
          <p className="text-sm text-default-500 leading-relaxed text-center">
            {oidc
              ? t("forgot.oidcReset")
              : t("forgot.askAdmin")}
          </p>
          <Link
            to="/login"
            className={buttonClass(
              { variant: "primary", size: "lg", fullWidth: true },
              authButton,
            )}
          >
            <ArrowLeft size={16} />
            {t("backToSignIn")}
          </Link>
        </div>
      ) : done ? (
        <div className={`${authCard} space-y-5 animate-fade-in`}>
          <div className="flex flex-col items-center gap-3 text-center">
            <MailCheck size={28} className="text-primary-400" />
            <p className="text-sm text-default-500 leading-relaxed">
              {t("forgot.sent")}
            </p>
            <p className="text-[11px] text-default-500">
              {t("forgot.noEmail")}
            </p>
          </div>
          <Link
            to="/login"
            className={buttonClass(
              { variant: "outline", size: "lg", fullWidth: true },
              authButtonPlain,
            )}
          >
            <ArrowLeft size={16} />
            {t("backToSignIn")}
          </Link>
        </div>
      ) : (
        <form onSubmit={onSubmit} className={authCard}>
          <div className="space-y-5">
            <div>
              <label htmlFor="fp-identifier" className={fieldLabel}>
                {t("fields.emailOrUsername")}
              </label>
              <TextInput
                id="fp-identifier"
                aria-label={t("fields.emailOrUsername")}
                value={identifier}
                onValueChange={setIdentifier}
                isRequired
                autoFocus
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck="false"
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
              isDisabled={!identifier.trim()}
              endContent={!submitting && <ArrowRight size={16} />}>
              {t("forgot.submit")}
            </Button>
          </div>
        </form>
      )}

      {!unavailable && !done && (
        <p className="text-center text-xs text-default-400 mt-7">
          <Trans
            t={t}
            i18nKey="forgot.remembered"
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
      )}
    </AuthShell>
  );
}
