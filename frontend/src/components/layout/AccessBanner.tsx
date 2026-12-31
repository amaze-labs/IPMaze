import { differenceInCalendarDays } from "date-fns";
import { Eye } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { useTenant } from "@/auth/TenantContext";
import { SOON_DAYS } from "@/components/common/Fact";
import { PageBanner } from "@/components/layout/PageBanner";
import { lastDay } from "@/lib/accessEnd";

/** Said on every page of a workspace this person's access to ends on a date
 *  (#742): on that date they are out, with nothing asked. */
export function AccessBanner() {
  const { t } = useTranslation("tenants");
  const { tenants, activeTenantId } = useTenant();
  const workspace = tenants.find((w) => w.id === activeTenantId);
  const at = workspace?.access_ends_at;
  if (!workspace || !at) return null;
  return (
    <PageBanner
      icon={Eye}
      tone={differenceInCalendarDays(new Date(at), new Date()) > SOON_DAYS ? "accent" : "warning"}
    >
      <Trans
        t={t}
        i18nKey="access.yours"
        values={{ workspace: workspace.name, date: lastDay(at) }}
        components={{ b: <span className="font-semibold text-foreground" /> }}
      />
    </PageBanner>
  );
}
