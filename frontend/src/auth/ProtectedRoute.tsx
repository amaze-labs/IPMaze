import { ReactNode, useEffect } from "react";
import { Navigate, Outlet, useNavigate } from "react-router-dom";
import { Spinner } from "@heroui/react";
import { useAuth } from "@/auth/AuthContext";
import { RequireEmail } from "@/components/auth/RequireEmail";
import { inviteReturnPath } from "@/lib/inviteResume";

export function ProtectedRoute({ children }: { children?: ReactNode }) {
  const { user, isLoading, config, configFailed } = useAuth();
  const navigate = useNavigate();

  // Back to an invitation link once a session exists (#304). The login page
  // returns there itself; this catches the OIDC callback, which always lands
  // on `/`, and a sign-up through /register on the way.
  useEffect(() => {
    if (isLoading || !user) return;
    const back = inviteReturnPath();
    if (back) navigate(back, { replace: true });
  }, [isLoading, user, navigate]);

  // No address of its own: none, or one an older account holds (#612).
  const needsEmail = !!user && (!user.email || user.email_shared);

  // Whether an account without an email may open the app is the server's
  // answer (#585): wait for it rather than load the app and take it back. A
  // config that can't be read (offline) doesn't lock anyone out.
  if (isLoading || (needsEmail && !config && !configFailed)) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-background">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }

  if (!user) return <Navigate to="/login" replace />;

  // The web app's gate only: API tokens work without an email.
  if (config?.email_required && needsEmail) return <RequireEmail key={user.id} />;

  return <>{children ?? <Outlet />}</>;
}
