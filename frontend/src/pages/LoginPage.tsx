import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button, Input } from "@heroui/react";
import { Eye, EyeOff, ArrowRight } from "lucide-react";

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

export function LoginPage() {
  const { user, login, isLoading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!authLoading && user) navigate("/", { replace: true });
  }, [user, authLoading, navigate]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(username, password);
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

  return (
    <div className="relative min-h-dvh flex items-center justify-center px-4 overflow-hidden">
      <AuroraBackground />

      <div className="relative w-full max-w-sm animate-slide-up">
        {/* Logo + title */}
        <div className="flex flex-col items-center gap-4 mb-10">
          <div className="relative">
            <div className="absolute inset-0 rounded-2xl bg-gradient-primary blur-2xl opacity-70 animate-pulse-glow" />
            <div className="relative w-14 h-14 rounded-2xl bg-gradient-primary-vivid flex items-center justify-center text-white font-bold text-lg shadow-lg shadow-primary/40 ring-inner-soft">
              IP
            </div>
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

        {/* Card */}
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
              Sign in
            </Button>
          </div>
        </form>

        <p className="text-center text-xs text-default-400 mt-7">
          New to IPMaze?{" "}
          <Link
            to="/register"
            className="text-primary-300 hover:text-primary-200 font-medium transition-colors"
          >
            Create an account
          </Link>
        </p>
      </div>
    </div>
  );
}
