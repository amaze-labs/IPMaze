import { ReactNode, useEffect } from "react";
import { Navigate, Outlet, useNavigate } from "react-router-dom";
import { Spinner } from "@heroui/react";
import { useAuth } from "@/auth/AuthContext";
import { inviteReturnPath } from "@/lib/inviteResume";

export function ProtectedRoute({ children }: { children?: ReactNode }) {
  const { user, isLoading } = useAuth();
  const navigate = useNavigate();

  // Back to an invitation link once a session exists (#304). The login page
  // returns there itself; this catches the OIDC callback, which always lands
  // on `/`, and a sign-up through /register on the way.
  useEffect(() => {
    if (isLoading || !user) return;
    const back = inviteReturnPath();
    if (back) navigate(back, { replace: true });
  }, [isLoading, user, navigate]);

  if (isLoading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-background">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }

  if (!user) return <Navigate to="/login" replace />;

  return <>{children ?? <Outlet />}</>;
}
