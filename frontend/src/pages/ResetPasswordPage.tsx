import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button, Input } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { Check, Eye, EyeOff, ArrowRight, KeyRound, X } from "lucide-react";

import { ApiError } from "@/api/client";
import { confirmPasswordReset, getPasswordPolicy } from "@/api/endpoints/auth";
import { allOk, checkPassword } from "@/auth/passwordPolicy";
import { AuroraBackground } from "@/components/common/AuroraBackground";

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};

const card =
  "rounded-2xl bg-content1/70 border border-foreground/[0.08] backdrop-blur-2xl p-6 shadow-2xl shadow-background/40 ring-inner-soft";

/** The page behind the emailed link (`/reset-password?token=…`). Same
 *  password rules as registration; on success every other session of the
 *  account has been logged out by the backend. */
export function ResetPasswordPage() {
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
      setError("Passwords don't match.");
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
          setError(
            "This reset link is invalid or has expired. Request a new one.",
          );
        }
      } else if (err instanceof ApiError && err.status === 404) {
        setError("Password recovery isn't enabled on this instance.");
      } else {
        setError(err instanceof Error ? err.message : "Could not reset the password.");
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
          Choose a new password
        </h1>
        <p className="text-sm text-default-400 mt-1.5">
          You&apos;ll be signed out everywhere else
        </p>
      </div>
    </div>
  );

  const backToLogin = (
    <Button
      as={Link}
      to="/login"
      color="primary"
      size="lg"
      fullWidth
      className="!rounded-2xl !h-[52px] shadow-glow font-semibold text-[15px]"
      startContent={<KeyRound size={16} />}>
      Go to sign in
    </Button>
  );

  return (
    <div className="relative min-h-dvh flex items-center justify-center px-4 py-10 overflow-hidden">
      <AuroraBackground />
      <div className="relative w-full max-w-sm animate-slide-up">
        {heading}

        {!token ? (
          <div className={`${card} space-y-5`}>
            <p className="text-sm text-default-300 leading-relaxed text-center">
              This link is missing its token. Open the link from the email, or{" "}
              <Link to="/forgot-password" className="text-primary-300 hover:text-primary-200">
                request a new one
              </Link>
              .
            </p>
            {backToLogin}
          </div>
        ) : done ? (
          <div className={`${card} space-y-5 animate-fade-in`}>
            <p className="text-sm text-default-300 leading-relaxed text-center">
              Password updated. Sign in with the new one.
            </p>
            {backToLogin}
          </div>
        ) : (
          <form onSubmit={onSubmit} className={card}>
            <div className="space-y-5">
              <div>
                <label htmlFor="rp-password" className={fieldLabel}>
                  New password
                </label>
                <Input
                  id="rp-password"
                  aria-label="New password"
                  type={showPw ? "text" : "password"}
                  value={password}
                  onValueChange={setPassword}
                  variant="bordered"
                  radius="md"
                  isRequired
                  autoFocus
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
                  <ul className="mt-2 space-y-1 pl-1" aria-label="Password requirements">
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
              </div>

              <div>
                <label htmlFor="rp-confirm" className={fieldLabel}>
                  Confirm password
                </label>
                <Input
                  id="rp-confirm"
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
                Set new password
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
