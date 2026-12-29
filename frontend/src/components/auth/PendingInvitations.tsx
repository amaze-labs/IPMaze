import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { listMyInvitations } from "@/api/endpoints/invitations";
import { authCard } from "@/components/auth/AuthShell";
import { InvitationList } from "@/components/common/InvitationList";

/** The invitations of an account with no workspace yet (#735), above the rest
 *  of the page; nothing while there is none. */
export function PendingInvitations() {
  const { t } = useTranslation("tenants");
  const { data: invitations = [] } = useQuery({
    queryKey: ["invitations"],
    queryFn: listMyInvitations,
  });
  // The live region is there before what it announces.
  return (
    <div role="status">
      {invitations.length > 0 && (
        <section className={`${authCard} mx-auto mb-6 max-w-[560px]`}>
          <h2 className="mb-4 text-sm font-semibold text-foreground">{t("invitations.title")}</h2>
          <InvitationList invitations={invitations} />
        </section>
      )}
    </div>
  );
}
