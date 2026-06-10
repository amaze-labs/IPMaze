import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button, Input } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { Check, Eye, EyeOff, ArrowRight, KeyRound, X } from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import { ApiError } from "@/api/client";
import { getPasswordPolicy } from "@/api/endpoints/auth";
import { allOk, checkPassword } from "@/auth/passwordPolicy";
import { AuroraBackground } from "@/components/common/AuroraBackground";

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};

export function RegisterPage() {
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
      setError("Passwords don't match.");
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
          setError("Username already taken.");
        }
      } else if (err instanceof ApiError && err.status === 422) {
        setError("Enter a valid email address.");
      } else {
        setError(err instanceof Error ? err.message : "Registration failed.");
      }
    } finally {
      setSubmitting(false);
    }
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
          Create your account
        </h1>
        <p className="text-sm text-default-400 mt-1.5">
          Get started in seconds
        </p>
      </div>
    </div>
  );

  // Until the config arrives we keep the page blank rather than render a
  // form that may turn out to be disabled. AuthContext keeps `config`
  // at null on fetch failure (no silent fallback), so this spinner is
  // also the "backend unreachable" state.
  if (!config) {
    return (
      <div className="relative min-h-dvh flex items-center justify-center px-4 py-10 overflow-hidden">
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

  if (config.mode === "oidc" || !config.registration_enabled) {
    return (
      <div className="relative min-h-dvh flex items-center justify-center px-4 py-10 overflow-hidden">
        <AuroraBackground />
        <div className="relative w-full max-w-sm animate-slide-up">
          {heading}
          <div className="rounded-2xl bg-content1/70 border border-foreground/[0.08] backdrop-blur-2xl p-6 shadow-2xl shadow-background/40 ring-inner-soft space-y-5">
            <p className="text-sm text-default-300 leading-relaxed text-center">
              {config.mode === "oidc"
                ? "Account creation is managed by your identity provider — sign in instead."
                : "Registration is disabled on this instance — contact your administrator."}
            </p>
            <Button
              as={Link}
              to="/login"
              color="primary"
              size="lg"
              fullWidth
              className="!rounded-2xl !h-[52px] shadow-glow font-semibold text-[15px]"
              startContent={<KeyRound size={16} />}
            >
              Go to sign in
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative min-h-dvh flex items-center justify-center px-4 py-10 overflow-hidden">
      <AuroraBackground />
      <div className="relative w-full max-w-sm animate-slide-up">
        {heading}

        <form
          onSubmit={onSubmit}
          className="rounded-2xl bg-content1/70 border border-foreground/[0.08] backdrop-blur-2xl p-6 shadow-2xl shadow-background/40 ring-inner-soft">
          <div className="space-y-5">
            <div>
              <label htmlFor="reg-username" className={fieldLabel}>
                Username
              </label>
              <Input
                id="reg-username"
                aria-label="Username"
                value={username}
                onValueChange={setUsername}
                variant="bordered"
                radius="md"
                isRequired
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck="false"
                classNames={inputClassNames}
              />
            </div>

            <div>
              <label htmlFor="reg-fullname" className={fieldLabel}>
                Full name{" "}
                <span className="text-default-500 normal-case tracking-normal">
                  (optional)
                </span>
              </label>
              <Input
                id="reg-fullname"
                aria-label="Full name"
                value={fullName}
                onValueChange={setFullName}
                variant="bordered"
                radius="md"
                classNames={inputClassNames}
              />
            </div>

            <div>
              <label htmlFor="reg-email" className={fieldLabel}>
                Email{" "}
                <span className="text-default-500 normal-case tracking-normal">
                  (optional, used for Gravatar)
                </span>
              </label>
              <Input
                id="reg-email"
                aria-label="Email"
                type="email"
                value={email}
                onValueChange={setEmail}
                variant="bordered"
                radius="md"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck="false"
                classNames={inputClassNames}
              />
            </div>

            <div>
              <label htmlFor="reg-password" className={fieldLabel}>
                Password
              </label>
              <Input
                id="reg-password"
                aria-label="Password"
                type={showPw ? "text" : "password"}
                value={password}
                onValueChange={setPassword}
                variant="bordered"
                radius="md"
                isRequired
                endContent={
                  <button
                    type="button"
                    onClick={() => setShowPw((v) => !v)}
                    className="text-default-400 hover:text-default-200 transition-colors"
                    aria-label={showPw ? "Hide password" : "Show password"}>
                    {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                }
                classNames={inputClassNames}
              />
              {policyChecks.length > 0 && (
                <ul
                  className="mt-2 space-y-1 pl-1"
                  aria-label="Password requirements">
                  {policyChecks.map((c) => (
                    <li
                      key={c.label}
                      className={`flex items-center gap-1.5 text-[11px] transition-colors ${
                        c.ok ? "text-success" : "text-default-500"
                      }`}>
                      {c.ok ? (
                        <Check size={12} strokeWidth={2.5} />
                      ) : (
                        <X size={12} strokeWidth={2.5} />
                      )}
                      <span>{c.label}</span>
                    </li>
                  ))}
                </ul>
              )}
              {policyQuery.data?.breach_check_enabled && (
                <p className="text-[10px] text-default-500 italic mt-1.5 pl-1">
                  Passwords are also checked against known data breaches on
                  submit.
                </p>
              )}
            </div>

            <div>
              <label htmlFor="reg-confirm" className={fieldLabel}>
                Confirm password
              </label>
              <Input
                id="reg-confirm"
                aria-label="Confirm password"
                type={showPw ? "text" : "password"}
                value={confirm}
                onValueChange={setConfirm}
                variant="bordered"
                radius="md"
                isRequired
                classNames={inputClassNames}
              />
            </div>

            {error && (
              <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger animate-fade-in">
                {error}
              </div>
            )}

            <Button
              type="submit"
              color="primary"
              size="lg"
              fullWidth
              className="!rounded-2xl !h-[52px] shadow-glow font-semibold text-[15px]"
              isLoading={submitting}
              isDisabled={!policySatisfied}
              endContent={!submitting && <ArrowRight size={16} />}>
              Create account
            </Button>
          </div>
        </form>

        <p className="text-center text-xs text-default-400 mt-7">
          Already have an account?{" "}
          <Link
            to="/login"
            className="text-primary-300 hover:text-primary-200 font-medium transition-colors">
            Sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
