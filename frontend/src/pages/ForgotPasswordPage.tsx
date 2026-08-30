import { useState } from "react";
import { Link } from "react-router-dom";
import { Button, Input } from "@heroui/react";
import { ArrowRight, KeyRound, MailCheck } from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import { requestPasswordReset } from "@/api/endpoints/auth";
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

/** "Forgot password?" — asks for an email or username and always ends on
 *  the same neutral message: the backend never says whether an account
 *  matched, and neither do we. */
export function ForgotPasswordPage() {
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
          ? "Too many attempts — wait a minute and try again."
          : "Could not send the request. Try again in a moment.",
      );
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
          Reset your password
        </h1>
        <p className="text-sm text-default-400 mt-1.5">
          We&apos;ll email you a link that works for 30 minutes
        </p>
      </div>
    </div>
  );

  const unavailable =
    config && (config.mode !== "local" || !config.password_reset_enabled);

  return (
    <div className="relative min-h-dvh flex items-center justify-center px-4 py-10 overflow-hidden">
      <AuroraBackground />
      <div className="relative w-full max-w-sm animate-slide-up">
        {heading}

        {unavailable ? (
          <div className={`${card} space-y-5`}>
            <p className="text-sm text-default-300 leading-relaxed text-center">
              {config?.mode === "oidc"
                ? "Passwords are managed by your identity provider — reset it there."
                : "Password recovery isn't enabled on this instance — contact your administrator."}
            </p>
            <Button
              as={Link}
              to="/login"
              color="primary"
              size="lg"
              fullWidth
              className="!rounded-2xl !h-[52px] shadow-glow font-semibold text-[15px]"
              startContent={<KeyRound size={16} />}>
              Back to sign in
            </Button>
          </div>
        ) : done ? (
          <div className={`${card} space-y-5 animate-fade-in`}>
            <div className="flex flex-col items-center gap-3 text-center">
              <MailCheck size={28} className="text-primary-400" />
              <p className="text-sm text-default-300 leading-relaxed">
                If an account with an email address matches, a reset link is on
                its way. Check your inbox — and the spam folder.
              </p>
              <p className="text-[11px] text-default-500">
                No email? The account may have no address on file. A signed-in
                user can add one in Settings.
              </p>
            </div>
            <Button
              as={Link}
              to="/login"
              variant="bordered"
              size="lg"
              fullWidth
              className="!rounded-2xl !h-[52px] font-semibold text-[15px]">
              Back to sign in
            </Button>
          </div>
        ) : (
          <form onSubmit={onSubmit} className={card}>
            <div className="space-y-5">
              <div>
                <label htmlFor="fp-identifier" className={fieldLabel}>
                  Email or username
                </label>
                <Input
                  id="fp-identifier"
                  aria-label="Email or username"
                  value={identifier}
                  onValueChange={setIdentifier}
                  variant="bordered"
                  radius="md"
                  isRequired
                  autoFocus
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck="false"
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
                isDisabled={!identifier.trim()}
                endContent={!submitting && <ArrowRight size={16} />}>
                Send reset link
              </Button>
            </div>
          </form>
        )}

        {!unavailable && !done && (
          <p className="text-center text-xs text-default-400 mt-7">
            Remembered it?{" "}
            <Link
              to="/login"
              className="text-primary-300 hover:text-primary-200 font-medium transition-colors">
              Sign in
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}
