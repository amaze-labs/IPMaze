import { Spinner } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { useTranslation } from "react-i18next";

import { formatApiError } from "@/api/client";
import { deletedOn, getAccountDeletion } from "@/api/endpoints/accountDeletion";
import { useAuth } from "@/auth/AuthContext";
import { AuthShell, authButton, authButtonPlain, authCard } from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { fieldLabel } from "@/components/ui/fields";
import { formatDate } from "@/lib/formatDate";
import { usePageTitle } from "@/lib/pageTitle";
import { useCancelDeletion } from "@/lib/useCancelDeletion";

/** All that an account waiting to be deleted can open (#681): what goes and
 *  when, and the way back. */
export function SuspendedAccountPage() {
  const { t } = useTranslation(["auth", "common", "layout", "settings"]);
  usePageTitle(t("suspended.title"));
  const { user, logout } = useAuth();
  const cancel = useCancelDeletion();
  const preview = useQuery({
    queryKey: ["account-deletion"],
    queryFn: () => getAccountDeletion(),
    staleTime: 0,
    gcTime: 0,
  });
  const dates = preview.data?.scheduled;

  return (
    <AuthShell
      title={t("suspended.title")}
      subtitle={user?.delete_after && t("suspended.subtitle", { date: formatDate(user.delete_after) })}
    >
      <div className={`${authCard} space-y-5`}>
        <section>
          <h2 className={fieldLabel}>{t("settings:deleteAccount.goes")}</h2>
          {preview.isPending ? (
            <div className="flex justify-center py-4">
              <Spinner size="sm" aria-label={t("common:states.loading")} />
            </div>
          ) : preview.isError ? (
            <p className="text-sm text-default-500">{formatApiError(preview.error)}</p>
          ) : (
            <ul className="divide-y divide-foreground/[0.06] rounded-medium border border-foreground/[0.08]">
              {user?.personal_workspace && (
                <Row name={t("common:entities.personal")} day={dates?.delete_after} />
              )}
              {preview.data.workspaces
                .filter((w) => w.outcome === "deleted")
                .map((w) => (
                  <Row key={w.id} name={w.name} day={deletedOn(w, dates ?? null)} />
                ))}
            </ul>
          )}
          {preview.data?.workspaces.some((w) => w.outcome === "deleted" && w.other_members > 0) && (
            <p className="mt-2 pl-1 text-xs leading-relaxed text-default-500">
              {t("suspended.handOver")}
            </p>
          )}
        </section>
        <Button
          variant="primary"
          size="lg"
          fullWidth
          className={authButton}
          isLoading={cancel.isPending}
          onPress={() => cancel.mutate()}
        >
          {t("layout:deletion.cancel")}
        </Button>
        <Button
          variant="outline"
          size="lg"
          fullWidth
          className={authButtonPlain}
          startContent={<LogOut size={16} />}
          onPress={() => void logout()}
        >
          {t("requireEmail.signOut")}
        </Button>
      </div>
    </AuthShell>
  );
}

function Row({ name, day }: { name: string; day: string | null | undefined }) {
  const { t } = useTranslation("settings");
  return (
    <li className="px-3 py-2">
      <p className="break-words text-sm font-medium">{name}</p>
      {day && (
        <p className="text-xs text-default-500">
          {t("deleteAccount.deletedOn", { date: formatDate(day) })}
        </p>
      )}
    </li>
  );
}
