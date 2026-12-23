import { useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowRight, Check } from "lucide-react";

import { useAuth } from "@/auth/AuthContext";
import { ApiError, formatApiError } from "@/api/client";
import { confirmEmail, lookupEmailLink } from "@/api/endpoints/auth";
import {
  AuthConnecting,
  AuthShell,
  authButton,
  authCard,
} from "@/components/auth/AuthShell";
import { Button, buttonClass } from "@/components/ui/Button";
import { usePageTitle } from "@/lib/pageTitle";

/** The page behind the emailed link (`/confirm-email?token=…`, #614). No
 *  session needed, and nothing happens before the button: a mail scanner
 *  opening the link must not confirm it. */
export function ConfirmEmailPage() {
  const { t } = useTranslation("auth");
  usePageTitle(t("confirmEmail.pageTitle"));
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const { user, refresh } = useAuth();
  // The address just confirmed. Kept apart from the queries: the link is spent
  // by then, and reading it again would answer that it is invalid.
  const [confirmed, setConfirmed] = useState<string | null>(null);

  const lookup = useQuery({
    queryKey: ["email-link", token],
    queryFn: () => lookupEmailLink(token),
    enabled: !!token && confirmed === null,
    retry: false,
    // A spent link answers 400: never re-ask behind the user's back.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  const confirm = useMutation({
    meta: { errorToast: false }, // shown on the page (#287)
    mutationFn: (_email: string) => confirmEmail(token),
    onSuccess: async (_done, email) => {
      setConfirmed(email);
      // Signed in here: the account on screen has its email now.
      if (user) await refresh();
    },
  });

  if (confirmed !== null) {
    return <Outcome>{t("confirmEmail.done", { email: confirmed })}</Outcome>;
  }

  if (token && lookup.isPending) {
    return <AuthConnecting label={t("confirmEmail.opening")} />;
  }

  const link = lookup.data;
  const bold = { b: <span className="font-medium text-foreground" /> };

  if (!link) {
    const err = lookup.error;
    return (
      <Outcome>
        {!token
          ? t("confirmEmail.missingToken")
          : err instanceof ApiError && err.status === 404
            ? t("confirmEmail.notEnabled")
            : formatApiError(err)}
      </Outcome>
    );
  }

  return (
    <AuthShell title={t("confirmEmail.title")}>
      <div className={`${authCard} space-y-5`}>
        <p className="text-sm text-default-500 leading-relaxed text-center break-words">
          <Trans
            t={t}
            i18nKey="confirmEmail.question"
            values={{ email: link.email, username: link.username }}
            components={bold}
          />
        </p>
        {link.moves && (
          <p className="rounded-lg bg-warning/10 border border-warning/20 px-3 py-2 text-xs text-foreground">
            {t("confirmEmail.moves")}
          </p>
        )}
        {confirm.isError && (
          <div
            role="alert"
            className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger animate-fade-in"
          >
            {formatApiError(confirm.error)}
          </div>
        )}
        <Button
          variant="primary"
          size="lg"
          fullWidth
          className={authButton}
          isLoading={confirm.isPending}
          startContent={!confirm.isPending && <Check size={16} />}
          onPress={() => confirm.mutate(link.email)}>
          {t("confirmEmail.submit")}
        </Button>
      </div>
    </AuthShell>
  );
}

function Outcome({ children }: { children: ReactNode }) {
  const { t } = useTranslation("auth");
  return (
    <AuthShell title={t("confirmEmail.title")}>
      <div className={`${authCard} space-y-5 animate-fade-in`}>
        <p className="text-sm text-default-500 leading-relaxed text-center break-words">
          {children}
        </p>
        <Link
          to="/"
          className={buttonClass(
            { variant: "primary", size: "lg", fullWidth: true },
            authButton,
          )}
        >
          {t("confirmEmail.openApp")}
          <ArrowRight size={16} />
        </Link>
      </div>
    </AuthShell>
  );
}
