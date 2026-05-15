import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button, Input } from "@heroui/react";
import { Eye, EyeOff, ArrowRight, KeyRound } from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import { ApiError } from "@/api/client";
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
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError("Passwords don't match.");
      return;
    }
    setSubmitting(true);
    try {
      await register(username, password, fullName || undefined);
      navigate("/", { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) {
        setError("Username already taken.");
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
        <div className="relative w-14 h-14 rounded-2xl bg-gradient-primary-vivid flex items-center justify-center text-white font-bold text-lg shadow-lg shadow-primary/40 ring-inner-soft">
          IP
        </div>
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
  // form that may turn out to be disabled.
  if (!config) {
    return (
      <div className="relative min-h-dvh flex items-center justify-center px-4 py-10 overflow-hidden">
        <AuroraBackground />
        <div className="relative w-full max-w-sm animate-fade-in">
          <div className="rounded-2xl bg-content1/70 border border-foreground/[0.08] backdrop-blur-2xl p-6 shadow-2xl shadow-background/40 ring-inner-soft h-[260px] flex items-center justify-center">
            <div className="h-8 w-8 rounded-full border-2 border-default-300 border-t-primary animate-spin" />
          </div>
        </div>
      </div>
    );
  }

  if (config.mode === "oidc") {
    return (
      <div className="relative min-h-dvh flex items-center justify-center px-4 py-10 overflow-hidden">
        <AuroraBackground />
        <div className="relative w-full max-w-sm animate-slide-up">
          {heading}
          <div className="rounded-2xl bg-content1/70 border border-foreground/[0.08] backdrop-blur-2xl p-6 shadow-2xl shadow-background/40 ring-inner-soft space-y-5">
            <p className="text-sm text-default-300 leading-relaxed text-center">
              Account creation is managed by your identity provider — sign in
              instead.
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
          className="rounded-2xl bg-content1/70 border border-foreground/[0.08] backdrop-blur-2xl p-6 shadow-2xl shadow-background/40 ring-inner-soft"
        >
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
                Full name <span className="text-default-500 normal-case tracking-normal">(optional)</span>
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
                    aria-label={showPw ? "Hide password" : "Show password"}
                  >
                    {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                }
                classNames={inputClassNames}
              />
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
              endContent={!submitting && <ArrowRight size={16} />}
            >
              Create account
            </Button>
          </div>
        </form>

        <p className="text-center text-xs text-default-400 mt-7">
          Already have an account?{" "}
          <Link
            to="/login"
            className="text-primary-300 hover:text-primary-200 font-medium transition-colors"
          >
            Sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
