import { useCallback, useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  KeyRound,
  ShieldCheck,
} from "lucide-react";

import { Separator } from "@heroui/react";

import { useAuth, OIDC_AUTOLOGIN_FLAG } from "@/auth/AuthContext";
import { ApiError } from "@/api/client";
import {
  AuthConnecting,
  AuthShell,
  authButton,
  authButtonPlain,
  authCard,
} from "@/components/auth/AuthShell";
import { RevealPasswordButton } from "@/components/auth/PasswordFields";
import { Button, buttonClass } from "@/components/ui/Button";
import { TextInput, fieldLabel } from "@/components/ui/fields";
import { usePageTitle } from "@/lib/pageTitle";
import { inviteReturnPath } from "@/lib/inviteResume";
import { PasskeyCancelled, PasskeyRefused, passkeysSupported } from "@/lib/webauthn";

export const OIDC_LOGIN_URL = "/api/auth/oidc/login";

// Friendly copy for the error codes the backend redirects us to from the
// OIDC callback. The slug enumeration is a closed set agreed with
// `backend/routers/auth_oidc.py::_OidcError`; anything we don't
// recognise falls back to a generic line so a future backend slug never
// surfaces a blank banner.
function describeError(code: string | null) {
  if (!code) return null;
  switch (code) {
    case "oidc_callback_failed":
      return "login.oidcErrors.callbackFailed" as const;
    case "email_not_allowed":
      return "login.oidcErrors.emailNotAllowed" as const;
    case "email_not_verified":
      return "login.oidcErrors.emailNotVerified" as const;
    case "state_mismatch":
    case "invalid_state_cookie":
    case "missing_state_cookie":
      return "login.oidcErrors.stateMismatch" as const;
    case "nonce_mismatch":
      return "login.oidcErrors.nonceMismatch" as const;
    case "idp_error":
      return "login.oidcErrors.idpError" as const;
    case "id_token_invalid":
      return "login.oidcErrors.idTokenInvalid" as const;
    case "token_exchange_failed":
      return "login.oidcErrors.tokenExchangeFailed" as const;
    case "discovery_failed":
      return "login.oidcErrors.discoveryFailed" as const;
    case "missing_username_claim":
      return "login.oidcErrors.missingUsernameClaim" as const;
    case "provisioning_failed":
      return "login.oidcErrors.provisioningFailed" as const;
    default:
      return "login.oidcErrors.generic" as const;
  }
}

export function LoginPage() {
  const { t } = useTranslation(["auth", "common"]);
  usePageTitle(t("login.pageTitle"));
  const { user, login, verifyMfa, loginWithPasskey, isLoading: authLoading, config } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passkeyPending, setPasskeyPending] = useState(false);
  const [passkeyUnused, setPasskeyUnused] = useState(false);
  const passkeyPrompt = useRef<AbortController>(null);
  // A passkey used after the page is gone must not sign anyone in.
  useEffect(() => () => passkeyPrompt.current?.abort(), []);
  // Two-factor step: shown after the password was accepted for an account
  // with MFA on. The backend holds the challenge in a 5-minute cookie.
  const [step, setStep] = useState<"credentials" | "mfa">("credentials");
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [mfaError, setMfaError] = useState<string | null>(null);
  // Capture the OIDC error code into a local state ON THE FIRST RENDER,
  // then strip it from the URL. Without the cleanup the banner would
  // stick around across an in-app navigation, and a later successful
  // local login would still show "Sign-in failed".
  const [oidcErrorKey] = useState(() =>
    describeError(searchParams.get("oidc_error")),
  );
  const oidcError = oidcErrorKey ? t(oidcErrorKey) : null;
  // True once we've decided to silently re-authenticate via the IdP, so the
  // OIDC card renders a "Signing you in…" state instead of flashing the
  // button right before the full-page redirect.
  const [autoRedirecting, setAutoRedirecting] = useState(false);

  useEffect(() => {
    if (searchParams.get("oidc_error")) {
      const next = new URLSearchParams(searchParams);
      next.delete("oidc_error");
      setSearchParams(next, { replace: true });
    }
    // Only on mount — once the param is captured into local state
    // there's nothing left for this effect to do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Into the app once signed in — or back to the invitation link that sent
  // the user here (#304). Once only: the submit handlers and the effect below
  // can both see the new session, and the second must not undo the first's
  // return to the invitation (the token is read once).
  const leftRef = useRef(false);
  const enterApp = useCallback(() => {
    if (leftRef.current) return;
    leftRef.current = true;
    navigate(inviteReturnPath() ?? "/", { replace: true });
  }, [navigate]);

  useEffect(() => {
    if (!authLoading && user) enterApp();
  }, [user, authLoading, enterApp]);

  // OIDC auto-login: when an unauthenticated user reaches the login page on an
  // OIDC instance, bounce straight to the IdP. If their SSO session is still
  // valid they return signed-in without touching the button ("auto-login on
  // return visits"); otherwise they get the IdP's own login. Guards:
  //   - only in OIDC mode, once auth state is known and there's no session
  //   - never after a failed attempt (oidc_error in the URL) — that would loop
  //   - at most once per tab, and not right after an explicit logout
  //     (both enforced via the sessionStorage flag, set here and on logout,
  //     cleared on a successful session in AuthContext)
  useEffect(() => {
    if (authLoading || user) return;
    if (config?.mode !== "oidc") return;
    if (oidcError) return;
    let attempted = false;
    try {
      attempted = !!sessionStorage.getItem(OIDC_AUTOLOGIN_FLAG);
      if (!attempted) sessionStorage.setItem(OIDC_AUTOLOGIN_FLAG, "1");
    } catch {
      // No sessionStorage (private mode): fall back to showing the button
      // rather than risking a redirect loop we can't guard.
      return;
    }
    if (attempted) return;
    setAutoRedirecting(true);
window.location.replace(OIDC_LOGIN_URL);
  }, [authLoading, user, config, oidcError]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setPasskeyUnused(false);
    setSubmitting(true);
    try {
      const { mfaRequired } = await login(username, password);
      if (mfaRequired) {
        setCode("");
        setUseRecovery(false);
        setMfaError(null);
        setStep("mfa");
        return;
      }
      enterApp();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setError(t("login.invalidCredentials"));
      } else {
        setError(err instanceof Error ? err.message : t("login.failed"));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function onPasskey() {
    setError(null);
    setPasskeyUnused(false);
    setPasskeyPending(true);
    passkeyPrompt.current = new AbortController();
    try {
      await loginWithPasskey(passkeyPrompt.current.signal);
      enterApp();
    } catch (err) {
      if (err instanceof PasskeyCancelled) setPasskeyUnused(true);
      // Any other message is the browser's, in English.
      else setError(err instanceof ApiError || err instanceof PasskeyRefused ? err.message : t("login.failed"));
    } finally {
      setPasskeyPending(false);
    }
  }

  async function onMfaSubmit(e: React.FormEvent) {
    e.preventDefault();
    setMfaError(null);
    setSubmitting(true);
    try {
      await verifyMfa(code.trim());
      enterApp();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        if (/expired/i.test(err.message)) {
          // The 5-minute challenge ran out — back to the password.
          setStep("credentials");
          setPassword("");
          setError(t("login.mfa.expired"));
        } else {
          setMfaError(
            useRecovery
              ? t("login.mfa.invalidRecovery")
              : t("login.mfa.invalidCode"),
          );
        }
      } else if (err instanceof ApiError && err.status === 429) {
        setMfaError(t("login.mfa.tooManyAttempts"));
      } else {
        setMfaError(err instanceof Error ? err.message : t("login.mfa.failed"));
      }
    } finally {
      setSubmitting(false);
    }
  }

  function backToCredentials() {
    setStep("credentials");
    setPassword("");
    setMfaError(null);
    setError(null);
  }

  // While the auth-config probe is in flight (or failed and is being
  // re-tried implicitly on page refresh) we don't know whether to
  // render the password form or the SSO button. Showing a spinner is
  // honest; falling back to "local" silently would render the password
  // form on an OIDC-only instance and confuse the user.
  if (!config) return <AuthConnecting label={t("connecting")} />;

  const title = t("login.title");
  const subtitle = t("login.subtitle");

  if (config.mode === "oidc") {
    const label = config.oidc?.button_label ?? t("login.ssoButton");
    // Silent re-auth in flight — show a connecting state, not the button.
    if (autoRedirecting) return <AuthConnecting label={t("login.signingIn")} />;
    return (
      <AuthShell title={title} subtitle={subtitle} showAbout>
        <div className={`${authCard} space-y-5`}>
          <p className="text-xs text-default-400 leading-relaxed text-center">
            {t("login.managedByIdp")}
          </p>
          {oidcError && (
            <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger animate-fade-in">
              {oidcError}
            </div>
          )}
          <a
            href={OIDC_LOGIN_URL}
            className={buttonClass(
              { variant: "primary", size: "lg", fullWidth: true },
              authButton
            )}
          >
            <KeyRound size={16} />
            {label}
          </a>
        </div>
      </AuthShell>
    );
  }

  if (step === "mfa") {
    return (
      <AuthShell title={title} subtitle={subtitle} showAbout>
        {/* An update never reloads this step away while the user is off
            reading the code (lib/updateGate.ts). */}
        <form onSubmit={onMfaSubmit} className={authCard} data-keep-page>
          <div className="space-y-5">
            <div className="flex items-start gap-3">
              <div className="shrink-0 h-9 w-9 rounded-xl bg-primary/15 border border-primary/30 flex items-center justify-center text-primary">
                <ShieldCheck size={18} />
              </div>
              <div className="leading-tight">
                <p className="text-sm font-semibold">{t("login.mfa.title")}</p>
                <p className="text-xs text-default-400 mt-1">
                  {useRecovery
                    ? t("login.mfa.enterRecovery")
                    : t("login.mfa.enterCode", { username })}
                </p>
              </div>
            </div>

            <div>
              <label htmlFor="login-mfa-code" className={fieldLabel}>
                {useRecovery ? t("login.mfa.recoveryCode") : t("login.mfa.authCode")}
              </label>
              <TextInput
                id="login-mfa-code"
                aria-label={useRecovery ? t("login.mfa.recoveryCode") : t("login.mfa.authCode")}
                value={code}
                onValueChange={setCode}
                isRequired
                autoFocus
                inputMode={useRecovery ? "text" : "numeric"}
                autoComplete="one-time-code"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck="false"
                placeholder={useRecovery ? "xxxxx-xxxxx-xxxxx" : "123456"}
                inputClassName="font-mono tracking-[0.3em]"
              />
            </div>

            {mfaError && (
              <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger animate-fade-in">
                {mfaError}
              </div>
            )}

            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              className={authButton}
              isLoading={submitting}
              isDisabled={code.trim().length === 0}
              endContent={!submitting && <ArrowRight size={16} />}
            >
              {t("login.mfa.verify")}
            </Button>

            <div className="flex items-center justify-between text-xs">
              <button
                type="button"
                onClick={backToCredentials}
                className="inline-flex items-center gap-1 text-default-400 hover:text-foreground transition-colors"
              >
                <ArrowLeft size={12} /> {t("common:actions.back")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setUseRecovery((v) => !v);
                  setCode("");
                  setMfaError(null);
                }}
                className="text-link hover:underline font-medium transition-colors"
              >
                {useRecovery ? t("login.mfa.useAuthenticator") : t("login.mfa.useRecovery")}
              </button>
            </div>
          </div>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell title={title} subtitle={subtitle} showAbout>
      {/* No update reloads the page under the browser's passkey prompt
          (lib/updateGate.ts). */}
      <form onSubmit={onSubmit} className={authCard} data-keep-page={passkeyPending || undefined}>
        <div className="space-y-5">
          <div>
            <label htmlFor="login-username" className={fieldLabel}>
              {t("fields.emailOrUsername")}
            </label>
            <TextInput
              id="login-username"
              aria-label={t("fields.emailOrUsername")}
              value={username}
              onValueChange={setUsername}
              isRequired
              autoComplete="username"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck="false"
            />
          </div>

          <div>
            <label htmlFor="login-password" className={fieldLabel}>
              {t("fields.password")}
            </label>
            <TextInput
              id="login-password"
              aria-label={t("fields.password")}
              type={showPw ? "text" : "password"}
              value={password}
              onValueChange={setPassword}
              isRequired
              autoComplete="current-password"
              endContent={<RevealPasswordButton shown={showPw} onToggle={() => setShowPw((v) => !v)} />}
            />
          </div>

          {(error || oidcError) && (
            <div role="alert" className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger animate-fade-in">
              {error ?? oidcError}
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            size="lg"
            fullWidth
            className={authButton}
            isLoading={submitting}
            isDisabled={passkeyPending}
            endContent={!submitting && <ArrowRight size={16} />}
          >
            {t("signIn")}
          </Button>

          {config.passkeys_enabled && passkeysSupported() && (
            <>
              <Separator />
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  fullWidth
                  className={authButtonPlain}
                  startContent={<KeyRound size={16} />}
                  isLoading={passkeyPending}
                  isDisabled={submitting}
                  onPress={onPasskey}
                >
                  {t("login.passkeyButton")}
                </Button>
                {/* Always there: a status added with its text may not be read out. */}
                <div role="status">
                  {passkeyUnused && (
                    <p className="mt-3 text-center text-xs text-default-500">{t("login.passkeyUnused")}</p>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </form>

      {config.mode === "local" && config.password_reset_enabled && (
        <p className="text-center text-xs text-default-400 mt-5">
          <Link
            to="/forgot-password"
            className="text-link hover:underline font-medium transition-colors"
          >
            {t("login.forgot")}
          </Link>
        </p>
      )}

      {config.registration_enabled && (
        <p className="text-center text-xs text-default-400 mt-7">
          <Trans
            t={t}
            i18nKey="login.newHere"
            components={{
              anchor: (
                <Link
                  to="/register"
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
