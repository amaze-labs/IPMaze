import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, LogOut } from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import { ApiError } from "@/api/client";
import { updateUser } from "@/api/endpoints/users";
import {
  AuthShell,
  authButton,
  authButtonPlain,
  authCard,
} from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { TextInput, fieldLabel } from "@/components/ui/fields";
import { usePageTitle } from "@/lib/pageTitle";

/** Shown in place of the app to an account with no email of its own when the
 *  server requires one (#585): none, or one an older account holds (#612).
 *  Saving it opens the page the user was going to. */
export function RequireEmail() {
  const { t } = useTranslation("auth");
  usePageTitle(t("requireEmail.pageTitle"));
  const { user, refresh, logout } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    setError(null);
    setSubmitting(true);
    try {
      await updateUser(user.id, {
        email: email.trim(),
        current_password: password,
      });
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) {
        setError(err.code === "email_required" ? err.message : t("register.invalidEmail"));
      } else {
        // A wrong password (403), an address another account has (409) and
        // the rate limit (429) say so themselves.
        setError(err instanceof Error ? err.message : t("requireEmail.failed"));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShell
      title={t("requireEmail.title")}
      subtitle={
        user?.email_shared
          ? t("requireEmail.sharedSubtitle", { email: user.email })
          : t("requireEmail.subtitle")
      }>
      <form onSubmit={onSubmit} className={authCard}>
        <div className="space-y-5">
          <div>
            <label htmlFor="require-email" className={fieldLabel}>
              {t("fields.email")}
            </label>
            <TextInput
              id="require-email"
              aria-label={t("fields.email")}
              type="email"
              value={email}
              onValueChange={setEmail}
              isRequired
              autoFocus
              autoComplete="email"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck="false"
            />
          </div>

          <div>
            <label htmlFor="require-email-password" className={fieldLabel}>
              {t("requireEmail.currentPassword")}
            </label>
            <TextInput
              id="require-email-password"
              aria-label={t("requireEmail.currentPassword")}
              type="password"
              value={password}
              onValueChange={setPassword}
              isRequired
              autoComplete="current-password"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger animate-fade-in"
            >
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
            endContent={!submitting && <ArrowRight size={16} />}>
            {t("requireEmail.submit")}
          </Button>
          <Button
            variant="outline"
            size="lg"
            fullWidth
            className={authButtonPlain}
            startContent={<LogOut size={16} />}
            onPress={() => void logout()}>
            {t("requireEmail.signOut")}
          </Button>
        </div>
      </form>
    </AuthShell>
  );
}
