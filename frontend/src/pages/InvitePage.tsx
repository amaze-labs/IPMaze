import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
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
import { Button, buttonClass } from "@/components/ui/Button";
import { TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { OIDC_LOGIN_URL } from "@/pages/LoginPage";
import { formatDate } from "@/lib/formatDate";
import { usePageTitle } from "@/lib/pageTitle";
import {
  rememberInvite,
  rememberJoinedTenant,
  takeInvite,
} from "@/lib/inviteResume";

const errorBox =
  "rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger animate-fade-in";

/** The page behind an emailed invitation (`/invite?token=…`, #304): join the
 *  workspace signed in, sign in first (and come back here), create the
 *  account the link invites, or decline — the link is the credential. */
export function InvitePage() {
  const { t } = useTranslation(["tenants", "auth", "settings"]);
  usePageTitle(t("invitePage.title"));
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
    return <AuthConnecting label={t("invitePage.opening")} />;
  }

  const title = t("invitePage.title");

  if (declined) {
    return (
      <AuthShell title={title} subtitle={t("invitePage.declinedSubtitle")}>
        <div className={`${authCard} space-y-5 animate-fade-in`}>
          <p className="text-sm text-default-500 leading-relaxed text-center">
            {t("invitePage.declined")}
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
        ? t("invitePage.invalid")
        : err instanceof ApiError && err.status === 429
          ? t("invitePage.tooManyAttempts")
          : formatApiError(err);
    return (
      <AuthShell title={title} subtitle={t("invitePage.linkSubtitle")}>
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
      {t("invitePage.decline")}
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
          oidcLabel={config.oidc?.button_label ?? t("auth:login.ssoButton")}
          declineButton={declineButton}
        />
      )}
    </AuthShell>
  );
}

function InvitedBy({ invitation }: { invitation: InvitationLink }) {
  const { t } = useTranslation(["tenants", "auth", "settings"]);
  return (
    <Trans
      t={t}
      i18nKey={
        invitation.invited_by
          ? "invitePage.invitedBy"
          : "invitePage.invitedByUnknown"
      }
      values={{
        inviter: invitation.invited_by,
        workspace: invitation.tenant_name,
        role: t(`roles.${invitation.role}`),
      }}
      components={{ b: <span className="font-medium text-foreground" /> }}
    />
  );
}

function Expires({ invitation }: { invitation: InvitationLink }) {
  const { t } = useTranslation(["tenants", "auth", "settings"]);
  return (
    <p className="text-xs text-default-400 text-center">
      {t("invitePage.expires", { date: formatDate(invitation.expires_at) })}
    </p>
  );
}

function ToTheApp() {
  const { t } = useTranslation(["tenants", "auth", "settings"]);
  return (
    <Link
      to="/"
      className={buttonClass(
        { variant: "primary", size: "lg", fullWidth: true },
        authButton,
      )}
    >
      {t("invitePage.goToApp")}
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
  const { t } = useTranslation(["tenants", "auth", "settings"]);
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
        setError(t("invitePage.invalid"));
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
            {t("invitePage.otherAccountTitle")}
          </p>
          <p className="text-xs text-default-400 leading-relaxed">
            <Trans
              t={t}
              i18nKey="invitePage.otherAccountBody"
              values={{ username }}
              components={{ b: <span className="font-medium text-foreground" /> }}
            />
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
          {t("settings:signOut")}
        </Button>
      </div>
    );
  }

  return (
    <div className={`${authCard} space-y-5`}>
      <div className="text-center space-y-2">
        <p className="text-sm font-semibold text-foreground break-words">
          {t("invitePage.join", {
            workspace: invitation.tenant_name,
            role: t(`roles.${invitation.role}`),
          })}
        </p>
        <p className="text-xs text-default-400">
          <Trans
            t={t}
            i18nKey="invitePage.joinAs"
            values={{ username }}
            components={{ b: <span className="font-medium text-foreground" /> }}
          />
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
          {t("invitePage.accept")}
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
  const { t } = useTranslation(["tenants", "auth", "settings"]);
  const navigate = useNavigate();

  if (oidc) {
    return (
      <div className={`${authCard} space-y-5`}>
        <p className="text-xs text-default-400 leading-relaxed text-center">
          {t("invitePage.signInToAccept")}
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
          {t("invitePage.signInToAccept")}
        </p>
        <Button
          variant="primary"
          size="lg"
          fullWidth
          className={authButton}
          onPress={signIn}
          startContent={<LogIn size={16} />}
        >
          {t("auth:signIn")}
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
        {t("invitePage.haveAccount")}{" "}
        <button
          type="button"
          onClick={signIn}
          className="text-link hover:underline font-medium transition-colors"
        >
          {t("auth:signIn")}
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
  const { t } = useTranslation(["tenants", "auth", "settings"]);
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
        } else if (err.code === "username_exists") {
          setError(t("auth:register.usernameTaken"));
        } else if (err.code === "invitation_cannot_register") {
          setError(t("invitePage.cannotRegister"));
        } else {
          setError(t("invitePage.invalid"));
        }
      } else if (err instanceof ApiError && err.status === 429) {
        setError(t("auth:login.mfa.tooManyAttempts"));
      } else {
        setError(formatApiError(err));
      }
    },
  });

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError(t("auth:password.mismatch"));
      return;
    }
    register.mutate();
  }

  return (
    <form onSubmit={onSubmit} className={authCard}>
      <div className="space-y-5">
        <p className="text-sm font-semibold text-foreground text-center">
          {t("auth:register.title")}
        </p>

        {invitation.email && (
          <div>
            <label htmlFor="inv-email" className={fieldLabel}>
              <Trans
                t={t}
                i18nKey="invitePage.emailLabel"
                components={{ suffix: <span className={fieldLabelSuffix} /> }}
              />
            </label>
            <TextInput
              id="inv-email"
              aria-label={t("auth:fields.email")}
              type="email"
              value={invitation.email}
              isReadOnly
            />
          </div>
        )}

        <div>
          <label htmlFor="inv-username" className={fieldLabel}>
            {t("auth:fields.username")}
          </label>
          <TextInput
            id="inv-username"
            aria-label={t("auth:fields.username")}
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
            <Trans
              t={t}
              i18nKey="auth:fields.fullNameOptional"
              components={{ suffix: <span className={fieldLabelSuffix} /> }}
            />
          </label>
          <TextInput
            id="inv-fullname"
            aria-label={t("auth:fields.fullName")}
            value={fullName}
            onValueChange={setFullName}
          />
        </div>

        <div>
          <label htmlFor="inv-password" className={fieldLabel}>
            {t("auth:fields.password")}
          </label>
          <TextInput
            id="inv-password"
            aria-label={t("auth:fields.password")}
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
                aria-label={showPw ? t("auth:password.hide") : t("auth:password.show")}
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
            {t("auth:fields.confirmPassword")}
          </label>
          <TextInput
            id="inv-confirm"
            aria-label={t("auth:fields.confirmPassword")}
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
          {t("invitePage.submit")}
        </Button>

        <Expires invitation={invitation} />
      </div>
    </form>
  );
}
