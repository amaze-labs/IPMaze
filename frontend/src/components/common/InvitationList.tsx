import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import type { MyInvitation } from "@/api/schemas";
import { acceptInvitation, declineInvitation } from "@/api/endpoints/invitations";
import { useTenant } from "@/auth/TenantContext";
import { InvitedSites } from "@/components/tenants/SiteLimit";
import { Button } from "@/components/ui/Button";
import { accessEnded, lastDay } from "@/lib/accessEnd";
import { formatDate } from "@/lib/formatDate";

/** The signed-in user's pending invitations, each with Accept (which enters
 *  the workspace) and Decline: the switcher's dialog, and the pages of an
 *  account with no workspace (#735). */
export function InvitationList({ invitations }: { invitations: MyInvitation[] }) {
  const { t } = useTranslation(["tenants", "errors"]);
  const queryClient = useQueryClient();
  const { enterWorkspace } = useTenant();

  // Settled, not just succeeded: a failed accept / decline (the invitation
  // was cancelled or expired meanwhile) must drop the dead row too. The
  // refetch's own failure is not the action's — invalidateQueries swallows it.
  const refetchInvitations = () =>
    queryClient.invalidateQueries({ queryKey: ["invitations"] });

  const accept = useMutation({
    mutationFn: (id: string) => acceptInvitation(id),
    onSuccess: async (outcome) => {
      await enterWorkspace(outcome.tenant_id);
    },
    onSettled: refetchInvitations,
  });

  const decline = useMutation({
    mutationFn: (id: string) => declineInvitation(id),
    onSettled: refetchInvitations,
  });

  const busy = accept.isPending || decline.isPending;

  return (
    <ul className="space-y-4">
      {invitations.map((inv: MyInvitation) => (
        <li
          key={inv.id}
          className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-foreground">
              {inv.tenant_name}
            </p>
            <p className="text-[13px] text-default-500">
              {inv.invited_by
                ? t("invitations.invitedBy", {
                    inviter: inv.invited_by,
                    role: t(`roles.${inv.role}`),
                  })
                : t("invitations.invitedByUnknown", {
                    role: t(`roles.${inv.role}`),
                  })}
            </p>
            {/* The access it gives (#742); the last line is the invitation's. */}
            {accessEnded(inv.access_ends_at) ? (
              <p className="text-[13px] text-danger">{t("errors:invitation_access_ended")}</p>
            ) : (
              <>
                <InvitedSites names={inv.site_names} />
                {inv.access_ends_at && (
                  <p className="text-[13px] text-default-500">{t("access.until", { date: lastDay(inv.access_ends_at) })}</p>
                )}
                <p className="text-[13px] text-default-400">
                  {t("invitations.expires", { date: formatDate(inv.expires_at) })}
                </p>
              </>
            )}
          </div>
          <div className="flex shrink-0 gap-2">
            <Button
              variant="outline"
              isDisabled={busy}
              isLoading={decline.isPending && decline.variables === inv.id}
              onPress={() => decline.mutate(inv.id)}
            >
              {t("invitations.decline")}
            </Button>
            <Button
              variant="primary"
              isDisabled={busy || accessEnded(inv.access_ends_at)}
              isLoading={accept.isPending && accept.variables === inv.id}
              onPress={() => accept.mutate(inv.id)}
            >
              {t("invitations.accept")}
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}
