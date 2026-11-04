import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Eye, EyeOff, KeyRound, LogIn, LogOut } from "lucide-react";

import { ApiError, formatApiError } from "@/api/client";
import { getPasswordPolicy } from "@/api/endpoints/auth";
import {
  acceptInvitationLink,
  declineInvitationLink,
  lookupInvitationLink,
  registerThroughInvitation,
} from "@/api/endpoints/invitations";
import { InvitationLink } from "@/api/schemas";
import { useAuth } from "@/auth/AuthContext";
import { allOk, checkPassword } from "@/auth/passwordPolicy";
import { useTenant } from "@/auth/TenantContext";
import {
  AuthConnecting,
  AuthShell,
  authButton,
  authButtonPlain,
  authCard,
} from "@/components/auth/AuthShell";
import { PasswordChecklist } from "@/components/auth/PasswordChecklist";
import { ROLE_LABEL } from "@/components/layout/TenantSwitcher";
import { Button, buttonClass } from "@/components/ui/Button";
import { TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { OIDC_LOGIN_URL } from "@/pages/LoginPage";
import {
  rememberInvite,
  rememberJoinedTenant,
  takeInvite,
} from "@/lib/inviteResume";

const INVALID = "This invitation is invalid or has expired.";
const errorBox =
  "rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger animate-fade-in";

/** The page behind an emailed invitation (`/invite?token=…`, #304): join the
 *  workspace signed in, sign in first (and come back here), create the
 *  account the link invites, or decline — the link is the credential. */
export function InvitePage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const { user, isLoading: authLoading, config } = useAuth();
  const [declined, setDeclined] = useState(false);

  // This page is where a remembered link resumes: once here, the copy kept
  // for the trip through the login page has done its job.
  useEffect(() => {
    takeInvite();
  }, []);

  const lookup = useQuery({
    queryKey: ["invitation-link", token],
    queryFn: () => lookupInvitationLink(token),
    enabled: !!token,
    retry: false,
    // A consumed link answers 400: never re-ask behind the user's back.
    refetchOnWindowFocus: false,
  });

  const decline = useMutation({
    mutationFn: () => declineInvitationLink(token),
    onSuccess: () => setDeclined(true),
  });

  if (!config || authLoading || (token && lookup.isPending)) {
    return <AuthConnecting label="Opening invitation…" />;
  }

  const title = "Workspace invitation";

  if (declined) {
    return (
      <AuthShell title={title} subtitle="You won't join this workspace">
        <div className={`${authCard} space-y-5 animate-fade-in`}>
          <p className="text-sm text-default-500 leading-relaxed text-center">
            Invitation declined.
          </p>
          <ToTheApp />
        </div>
      </AuthShell>
    );
  }

  if (!token || lookup.isError || !lookup.data) {
    const err = lookup.error;
    const message =
      !token || (err instanceof ApiError && err.status === 400)
        ? INVALID
        : err instanceof ApiError && err.status === 429
          ? "Too many attempts. Wait a minute and open the link again."
          : formatApiError(err);
    return (
      <AuthShell title={title} subtitle="Open the link from the email">
        <div className={`${authCard} space-y-5`}>
          <p className="text-sm text-default-500 leading-relaxed text-center">
            {message}
          </p>
          <ToTheApp />
        </div>
      </AuthShell>
    );
  }

  const invitation = lookup.data;
  const declineButton = (
    <Button
      variant="outline"
      size="lg"
      fullWidth
      className={authButtonPlain}
      isLoading={decline.isPending}
      onPress={() => decline.mutate()}
    >
      Decline
    </Button>
  );

  return (
    <AuthShell title={title} subtitle={<InvitedBy invitation={invitation} />}>
      {user ? (
        <SignedIn
          token={token}
          invitation={invitation}
          username={user.username}
          declineButton={declineButton}
          declining={decline.isPending}
        />
      ) : (
        <SignedOut
          token={token}
          invitation={invitation}
          oidc={config.mode === "oidc"}
          oidcLabel={config.oidc?.button_label ?? "Sign in with SSO"}
          declineButton={declineButton}
        />
      )}
    </AuthShell>
  );
}

function InvitedBy({ invitation }: { invitation: InvitationLink }) {
  return (
    <>
      {invitation.invited_by ?? "Someone"} invited you to{" "}
      <span className="font-medium text-foreground">
        {invitation.tenant_name}
      </span>{" "}
      as {ROLE_LABEL[invitation.role]}
    </>
  );
}

function Expires({ invitation }: { invitation: InvitationLink }) {
  return (
    <p className="text-xs text-default-400 text-center">
      Expires {new Date(invitation.expires_at).toLocaleDateString()}
    </p>
  );
}

function ToTheApp() {
  return (
    <Link
      to="/"
      className={buttonClass(
        { variant: "primary", size: "lg", fullWidth: true },
        authButton,
      )}
    >
      Go to IPMaze
      <ArrowRight size={16} />
    </Link>
  );
}

function SignedIn({
  token,
  invitation,
  username,
  declineButton,
  declining,
}: {
  token: string;
  invitation: InvitationLink;
  username: string;
  declineButton: React.ReactNode;
  declining: boolean;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { logout } = useAuth();
  const { refreshTenants, setActiveTenant } = useTenant();
  // Set by a 403 on accept: the lookup can't say whose a bound invitation is
  // (by design), so only accepting tells us it is someone else's.
  const [otherAccount, setOtherAccount] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const accept = useMutation({
    mutationFn: () => acceptInvitationLink(token),
    // Every error is drawn under the buttons, the 403 as its own state.
    meta: { errorToast: false },
    onMutate: () => setError(null),
    onSuccess: async (outcome) => {
      // Pull the new membership first, then switch into the workspace
      // (setActiveTenant validates against the refreshed list).
      // The link is spent: drop its lookup, or the switch's
      // invalidate-everything would re-ask for it (a 400) on the way out.
      queryClient.removeQueries({ queryKey: ["invitation-link", token] });
      await refreshTenants();
      setActiveTenant(outcome.tenant_id);
      navigate("/", { replace: true });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 403 && invitation.bound) {
        setOtherAccount(true);
      } else if (err instanceof ApiError && err.status === 400) {
        setError(INVALID);
      } else {
        setError(formatApiError(err));
      }
    },
  });

  if (otherAccount) {
    return (
      <div className={`${authCard} space-y-5 animate-fade-in`}>
        <div className="text-center space-y-2">
          <p className="text-sm font-semibold text-foreground">
            This invitation is for another account
          </p>
          <p className="text-xs text-default-400 leading-relaxed">
            You're signed in as{" "}
            <span className="font-medium text-foreground">{username}</span>.
            Sign out, then open the link again with the account it was sent
            to.
          </p>
        </div>
        <Button
          variant="primary"
          size="lg"
          fullWidth
          className={authButton}
          onPress={() => void logout()}
          startContent={<LogOut size={16} />}
        >
          Sign out
        </Button>
      </div>
    );
  }

  return (
    <div className={`${authCard} space-y-5`}>
      <div className="text-center space-y-2">
        <p className="text-sm font-semibold text-foreground break-words">
          Join "{invitation.tenant_name}" as {ROLE_LABEL[invitation.role]}
        </p>
        <p className="text-xs text-default-400">
          You'll join as{" "}
          <span className="font-medium text-foreground">{username}</span>
        </p>
      </div>
      {error && <div className={errorBox}>{error}</div>}
      <div className="grid grid-cols-2 gap-3">
        {declineButton}
        <Button
          variant="primary"
          size="lg"
          fullWidth
          className={authButton}
          isLoading={accept.isPending}
          isDisabled={declining}
          onPress={() => accept.mutate()}
        >
          Accept
        </Button>
      </div>
      <Expires invitation={invitation} />
    </div>
  );
}

function SignedOut({
  token,
  invitation,
  oidc,
  oidcLabel,
  declineButton,
}: {
  token: string;
  invitation: InvitationLink;
  oidc: boolean;
  oidcLabel: string;
  declineButton: React.ReactNode;
}) {
  const navigate = useNavigate();

  if (oidc) {
    return (
      <div className={`${authCard} space-y-5`}>
        <p className="text-xs text-default-400 leading-relaxed text-center">
          Sign in to accept. You'll come back here afterwards.
        </p>
        <a
          href={OIDC_LOGIN_URL}
          onClick={() => rememberInvite(token)}
          className={buttonClass(
            { variant: "primary", size: "lg", fullWidth: true },
            authButton,
          )}
        >
          <KeyRound size={16} />
          {oidcLabel}
        </a>
        {declineButton}
        <Expires invitation={invitation} />
      </div>
    );
  }

  const signIn = () => {
    rememberInvite(token);
    navigate("/login");
  };

  if (!invitation.can_register) {
    return (
      <div className={`${authCard} space-y-5`}>
        <p className="text-xs text-default-400 leading-relaxed text-center">
          Sign in to accept. You'll come back here afterwards.
        </p>
        <Button
          variant="primary"
          size="lg"
          fullWidth
          className={authButton}
          onPress={signIn}
          startContent={<LogIn size={16} />}
        >
          Sign in
        </Button>
        {declineButton}
        <Expires invitation={invitation} />
      </div>
    );
  }

  return (
    <>
      <SignUpForm token={token} invitation={invitation} />
      <div className="mt-5">{declineButton}</div>
      <p className="text-center text-xs text-default-400 mt-7">
        I already have an account →{" "}
        <button
          type="button"
          onClick={signIn}
          className="text-link hover:underline font-medium transition-colors"
        >
          Sign in
        </button>
      </p>
    </>
  );
}

/** Create the account the link invites (local auth, `can_register`): the
 *  email is the invitation's and can't be changed; the backend signs the new
 *  account in and has already made it a member. */
function SignUpForm({
  token,
  invitation,
}: {
  token: string;
  invitation: InvitationLink;
}) {
  const navigate = useNavigate();
  const { refresh } = useAuth();
  const [username, setUsername] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const policyQuery = useQuery({
    queryKey: ["password-policy"],
    queryFn: getPasswordPolicy,
    staleTime: 5 * 60 * 1000,
  });
  const policyChecks = policyQuery.data
    ? checkPassword(password, policyQuery.data)
    : [];
  const policySatisfied = !policyQuery.data || allOk(policyChecks);

  const register = useMutation({
    mutationFn: () =>
      registerThroughInvitation({
        token,
        username,
        password,
        full_name: fullName.trim() || undefined,
      }),
    // Drawn above the submit button, like the register page.
    meta: { errorToast: false },
    onSuccess: async (result) => {
      // The new session reconciles the workspace list from scratch (and
      // remounts the app under it), so the switch can't be made from here:
      // the reconcile enters the stashed workspace instead of Personal.
      rememberJoinedTenant(result.tenant_id);
      await refresh();
      navigate("/", { replace: true });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 400) {
        const inner = (err.detail as { detail?: unknown } | undefined)?.detail;
        if (
          inner &&
          typeof inner === "object" &&
          Array.isArray((inner as { errors?: unknown }).errors)
        ) {
          setError((inner as { errors: string[] }).errors.join(". "));
        } else if (err.message === "Username already exists") {
          setError("Username already taken.");
        } else if (err.message === "This invitation can't create an account") {
          setError("This invitation can't create an account any more — sign in instead.");
        } else {
          setError(INVALID);
        }
      } else if (err instanceof ApiError && err.status === 429) {
        setError("Too many attempts. Wait a minute and try again.");
      } else {
        setError(formatApiError(err));
      }
    },
  });

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError("Passwords don't match.");
      return;
    }
    register.mutate();
  }

  return (
    <form onSubmit={onSubmit} className={authCard}>
      <div className="space-y-5">
        <p className="text-sm font-semibold text-foreground text-center">
          Create your account
        </p>

        {invitation.email && (
          <div>
            <label htmlFor="inv-email" className={fieldLabel}>
              Email{" "}
              <span className={fieldLabelSuffix}>(the invited address)</span>
            </label>
            <TextInput
              id="inv-email"
              aria-label="Email"
              type="email"
              value={invitation.email}
              isReadOnly
            />
          </div>
        )}

        <div>
          <label htmlFor="inv-username" className={fieldLabel}>
            Username
          </label>
          <TextInput
            id="inv-username"
            aria-label="Username"
            value={username}
            onValueChange={setUsername}
            isRequired
            autoFocus
            autoComplete="username"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck="false"
          />
        </div>

        <div>
          <label htmlFor="inv-fullname" className={fieldLabel}>
            Full name <span className={fieldLabelSuffix}>(optional)</span>
          </label>
          <TextInput
            id="inv-fullname"
            aria-label="Full name"
            value={fullName}
            onValueChange={setFullName}
          />
        </div>

        <div>
          <label htmlFor="inv-password" className={fieldLabel}>
            Password
          </label>
          <TextInput
            id="inv-password"
            aria-label="Password"
            type={showPw ? "text" : "password"}
            value={password}
            onValueChange={setPassword}
            isRequired
            autoComplete="new-password"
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
          />
          <PasswordChecklist
            checks={policyChecks}
            breachCheck={!!policyQuery.data?.breach_check_enabled}
          />
        </div>

        <div>
          <label htmlFor="inv-confirm" className={fieldLabel}>
            Confirm password
          </label>
          <TextInput
            id="inv-confirm"
            aria-label="Confirm password"
            type={showPw ? "text" : "password"}
            value={confirm}
            onValueChange={setConfirm}
            isRequired
            autoComplete="new-password"
          />
        </div>

        {error && <div className={errorBox}>{error}</div>}

        <Button
          type="submit"
          variant="primary"
          size="lg"
          fullWidth
          className={authButton}
          isLoading={register.isPending}
          isDisabled={!policySatisfied}
          endContent={!register.isPending && <ArrowRight size={16} />}
        >
          Create account and join
        </Button>

        <Expires invitation={invitation} />
      </div>
    </form>
  );
}
