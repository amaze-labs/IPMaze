import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button, Input } from "@heroui/react";
import {
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  ShieldCheck,
} from "lucide-react";

import { useAuth, OIDC_AUTOLOGIN_FLAG } from "@/auth/AuthContext";
import { ApiError } from "@/api/client";
import { AuroraBackground } from "@/components/common/AuroraBackground";

const OIDC_LOGIN_URL = "/api/auth/oidc/login";

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};

// Friendly copy for the error codes the backend redirects us to from the
// OIDC callback. The slug enumeration is a closed set agreed with
// `backend/routers/auth_oidc.py::_OidcError`; anything we don't
// recognise falls back to a generic line so a future backend slug never
// surfaces a blank banner.
function describeError(code: string | null): string | null {
  if (!code) return null;
  switch (code) {
    case "oidc_callback_failed":
      return "Sign-in failed. Please try again or contact your administrator.";
    case "email_not_allowed":
      return "Your email is not authorised to access this instance.";
    case "state_mismatch":
    case "invalid_state_cookie":
    case "missing_state_cookie":
      return "Your sign-in session expired or was tampered with. Please try again.";
    case "nonce_mismatch":
      return "Sign-in could not be verified. Please try again.";
    case "idp_error":
      return "Your identity provider reported an error. Please try again or contact your administrator.";
    case "id_token_invalid":
      return "The identity provider returned an invalid token. Contact your administrator.";
    case "token_exchange_failed":
      return "Could not complete sign-in with your identity provider. Please try again.";
    case "discovery_failed":
      return "Could not reach your identity provider. Please try again later.";
    case "missing_username_claim":
      return "Your identity provider did not return a username. Contact your administrator.";
    case "provisioning_failed":
      return "Could not provision your account. Please try again or contact your administrator.";
    default:
      return "Sign-in failed.";
  }
}

export function LoginPage() {
  const { user, login, verifyMfa, isLoading: authLoading, config } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
  const [oidcError] = useState<string | null>(() =>
    describeError(searchParams.get("oidc_error")),
  );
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

  useEffect(() => {
    if (!authLoading && user) navigate("/", { replace: true });
  }, [user, authLoading, navigate]);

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
      navigate("/", { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setError("Invalid username or password.");
      } else {
        setError(err instanceof Error ? err.message : "Login failed.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function onMfaSubmit(e: React.FormEvent) {
    e.preventDefault();
    setMfaError(null);
    setSubmitting(true);
    try {
      await verifyMfa(code.trim());
      navigate("/", { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        if (/expired/i.test(err.message)) {
          // The 5-minute challenge ran out — back to the password.
          setStep("credentials");
          setPassword("");
          setError("Your sign-in expired. Enter your password again.");
        } else {
          setMfaError(
            useRecovery
              ? "That recovery code isn't valid (each one works once)."
              : "That code isn't valid. Codes change every 30 seconds.",
          );
        }
      } else if (err instanceof ApiError && err.status === 429) {
        setMfaError("Too many attempts. Wait a minute and try again.");
      } else {
        setMfaError(err instanceof Error ? err.message : "Verification failed.");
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
  if (!config) {
    return (
      <div className="relative min-h-dvh flex items-center justify-center px-4 overflow-hidden">
        <AuroraBackground />
        <div className="relative w-full max-w-sm animate-fade-in">
          <div className="rounded-2xl bg-content1/70 border border-foreground/[0.08] backdrop-blur-2xl p-6 shadow-2xl shadow-background/40 ring-inner-soft h-[260px] flex flex-col items-center justify-center gap-3">
            <div className="h-8 w-8 rounded-full border-2 border-default-300 border-t-primary animate-spin" />
            <span className="text-xs text-default-500 uppercase tracking-[0.18em]">
              Connecting…
            </span>
          </div>
        </div>
      </div>
    );
  }

  const heading = (
    <div className="flex flex-col items-center gap-4 mb-10">
      <div className="relative">
        <div className="absolute inset-0 rounded-2xl bg-gradient-primary blur-2xl opacity-70 animate-pulse-glow" />
        <img
          src="/logo.jpg"
          alt="IPMaze logo"
          className="relative w-14 h-14 rounded-2xl object-cover shadow-lg shadow-primary/40 ring-inner-soft"
        />
      </div>
      <div className="text-center">
        <h1 className="text-2xl font-semibold tracking-tight bg-gradient-text bg-clip-text text-transparent">
          Welcome to IPMaze
        </h1>
        <p className="text-sm text-default-400 mt-1.5">
          Sign in to your workspace
        </p>
      </div>
    </div>
  );

  if (config.mode === "oidc") {
    const label = config.oidc?.button_label ?? "Sign in with SSO";
    // Silent re-auth in flight — show a connecting state, not the button.
    if (autoRedirecting) {
      return (
        <div className="relative min-h-dvh flex items-center justify-center px-4 overflow-hidden">
          <AuroraBackground />
          <div className="relative w-full max-w-sm animate-fade-in">
            <div className="rounded-2xl bg-content1/70 border border-foreground/[0.08] backdrop-blur-2xl p-6 shadow-2xl shadow-background/40 ring-inner-soft h-[260px] flex flex-col items-center justify-center gap-3">
              <div className="h-8 w-8 rounded-full border-2 border-default-300 border-t-primary animate-spin" />
              <span className="text-xs text-default-500 uppercase tracking-[0.18em]">
                Signing you in…
              </span>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="relative min-h-dvh flex items-center justify-center px-4 overflow-hidden">
        <AuroraBackground />
        <div className="relative w-full max-w-sm animate-slide-up">
          {heading}
          <div className="rounded-2xl bg-content1/70 border border-foreground/[0.08] backdrop-blur-2xl p-6 shadow-2xl shadow-background/40 ring-inner-soft space-y-5">
            <p className="text-xs text-default-400 leading-relaxed text-center">
              Authentication for this instance is managed by your identity
              provider.
            </p>
            {oidcError && (
              <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger animate-fade-in">
                {oidcError}
              </div>
            )}
            <Button
              as="a"
              href={OIDC_LOGIN_URL}
              color="primary"
              size="lg"
              fullWidth
              className="!rounded-2xl !h-[52px] shadow-glow font-semibold text-[15px]"
              startContent={<KeyRound size={16} />}
            >
              {label}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (step === "mfa") {
    return (
      <div className="relative min-h-dvh flex items-center justify-center px-4 overflow-hidden">
        <AuroraBackground />

        <div className="relative w-full max-w-sm animate-slide-up">
          {heading}

          <form
            onSubmit={onMfaSubmit}
            className="rounded-2xl bg-content1/70 border border-foreground/[0.08] backdrop-blur-2xl p-6 shadow-2xl shadow-background/40 ring-inner-soft"
          >
            <div className="space-y-5">
              <div className="flex items-start gap-3">
                <div className="shrink-0 h-9 w-9 rounded-xl bg-primary/15 border border-primary/30 flex items-center justify-center text-primary">
                  <ShieldCheck size={18} />
                </div>
                <div className="leading-tight">
                  <p className="text-sm font-semibold">Two-factor authentication</p>
                  <p className="text-xs text-default-400 mt-1">
                    {useRecovery
                      ? "Enter one of your recovery codes."
                      : `Enter the 6-digit code from your authenticator app for ${username}.`}
                  </p>
                </div>
              </div>

              <div>
                <label htmlFor="login-mfa-code" className={fieldLabel}>
                  {useRecovery ? "Recovery code" : "Authentication code"}
                </label>
                <Input
                  id="login-mfa-code"
                  aria-label={useRecovery ? "Recovery code" : "Authentication code"}
                  value={code}
                  onValueChange={setCode}
                  variant="bordered"
                  radius="md"
                  isRequired
                  autoFocus
                  inputMode={useRecovery ? "text" : "numeric"}
                  autoComplete="one-time-code"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck="false"
                  placeholder={useRecovery ? "xxxxx-xxxxx" : "123456"}
                  classNames={{
                    ...inputClassNames,
                    input: `${inputClassNames.input} font-mono tracking-[0.3em]`,
                  }}
                />
              </div>

              {mfaError && (
                <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger animate-fade-in">
                  {mfaError}
                </div>
              )}

              <Button
                type="submit"
                color="primary"
                size="lg"
                fullWidth
                className="!rounded-2xl !h-[52px] shadow-glow font-semibold text-[15px]"
                isLoading={submitting}
                isDisabled={code.trim().length === 0}
                endContent={!submitting && <ArrowRight size={16} />}
              >
                Verify
              </Button>

              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={backToCredentials}
                  className="inline-flex items-center gap-1 text-default-400 hover:text-foreground transition-colors"
                >
                  <ArrowLeft size={12} /> Back
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setUseRecovery((v) => !v);
                    setCode("");
                    setMfaError(null);
                  }}
                  className="text-primary-300 hover:text-primary-200 font-medium transition-colors"
                >
                  {useRecovery ? "Use authenticator code" : "Use a recovery code"}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="relative min-h-dvh flex items-center justify-center px-4 overflow-hidden">
      <AuroraBackground />

      <div className="relative w-full max-w-sm animate-slide-up">
        {heading}

        <form
          onSubmit={onSubmit}
          className="rounded-2xl bg-content1/70 border border-foreground/[0.08] backdrop-blur-2xl p-6 shadow-2xl shadow-background/40 ring-inner-soft"
        >
          <div className="space-y-5">
            <div>
              <label htmlFor="login-username" className={fieldLabel}>
                Username
              </label>
              <Input
                id="login-username"
                aria-label="Username"
                value={username}
                onValueChange={setUsername}
                variant="bordered"
                radius="md"
                isRequired
                autoComplete="username"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck="false"
                classNames={inputClassNames}
              />
            </div>

            <div>
              <label htmlFor="login-password" className={fieldLabel}>
                Password
              </label>
              <Input
                id="login-password"
                aria-label="Password"
                type={showPw ? "text" : "password"}
                value={password}
                onValueChange={setPassword}
                variant="bordered"
                radius="md"
                isRequired
                autoComplete="current-password"
                endContent={
                  <button
                    type="button"
                    onClick={() => setShowPw((v) => !v)}
                    className="text-default-400 hover:text-default-200 transition-colors"
                    aria-label={showPw ? "Hide password" : "Show password"}
                  >
                    {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                }
                classNames={inputClassNames}
              />
            </div>

            {(error || oidcError) && (
              <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger animate-fade-in">
                {error ?? oidcError}
              </div>
            )}

            <Button
              type="submit"
              color="primary"
              size="lg"
              fullWidth
              className="!rounded-2xl !h-[52px] shadow-glow font-semibold text-[15px]"
              isLoading={submitting}
              endContent={!submitting && <ArrowRight size={16} />}
            >
              Sign in
            </Button>
          </div>
        </form>

        {config.mode === "local" && config.password_reset_enabled && (
          <p className="text-center text-xs text-default-400 mt-5">
            <Link
              to="/forgot-password"
              className="text-primary-300 hover:text-primary-200 font-medium transition-colors"
            >
              Forgot your password?
            </Link>
          </p>
        )}

        {config.registration_enabled && (
          <p className="text-center text-xs text-default-400 mt-7">
            New to IPMaze?{" "}
            <Link
              to="/register"
              className="text-primary-300 hover:text-primary-200 font-medium transition-colors"
            >
              Create an account
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}
