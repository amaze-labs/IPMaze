import { useQuery } from "@tanstack/react-query";
import { differenceInCalendarDays } from "date-fns";
import { Eye } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { listSites } from "@/api/endpoints/sites";
import { useSiteless } from "@/auth/siteAccess";
import { useTenant } from "@/auth/TenantContext";
import { SOON_DAYS } from "@/components/common/Fact";
import { PageBanner } from "@/components/layout/PageBanner";
import { lastDay } from "@/lib/accessEnd";
import { formatList } from "@/lib/formatList";

const components = { b: <span className="font-semibold text-foreground" /> };

/** Said on every page of a workspace this person sees only some sites of, or
 *  whose access to ends on a date (#742): nothing on the pages says that there
 *  is more, and on that date they are out, with nothing asked. */
export function AccessBanner() {
  const { t } = useTranslation("tenants");
  const { tenants, activeTenantId } = useTenant();
  const nowhere = useSiteless();
  const workspace = tenants.find((w) => w.id === activeTenantId);
  const kept = workspace?.sites ?? null;
  // Theirs are the only ones the list has.
  const { data: sites } = useQuery({ queryKey: ["sites"], queryFn: listSites, enabled: !!kept });
  const at = workspace?.access_ends_at;
  if (!workspace || (!at && !kept)) return null;
  const soon = !!at && differenceInCalendarDays(new Date(at), new Date()) <= SOON_DAYS;
  const values = { workspace: workspace.name, date: at ? lastDay(at) : "", sites: formatList((sites ?? []).map((s) => s.name)) };
  return (
    <PageBanner icon={Eye} tone={soon || nowhere ? "warning" : "accent"}>
      {nowhere ? (
        <Trans t={t} i18nKey="access.seeingNowhere" values={values} components={components} />
      ) : (
        kept && sites && <Trans t={t} i18nKey="access.seeing" values={values} components={components} />
      )}
      {kept && at && " "}
      {at && <Trans t={t} i18nKey={kept ? "access.yoursEnds" : "access.yours"} values={values} components={components} />}
    </PageBanner>
  );
}
