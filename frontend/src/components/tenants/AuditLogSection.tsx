import { useState } from "react";
import { Spinner } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { format, formatDistanceToNow } from "date-fns";
import { Trans, useTranslation } from "react-i18next";

import { listTenantAudit } from "@/api/endpoints/audit";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { ModalSection } from "@/components/ui/Modal";
import { dateFnsLocale } from "@/lib/dateLocale";
import { AuditLogModal } from "@/components/tenants/AuditLogModal";
import { ActorText, CategoryChip, targetText } from "@/components/tenants/auditParts";

interface AuditLogSectionProps {
  tenantId: string;
  tenantName?: string;
}

/** How many events the tab shows; the rest is the full log's. */
const LATEST = 10;

/** The Audit log tab: the latest events at a glance, no filters. "Show full
 *  log" opens `AuditLogModal`, where the filters, the pages and each
 *  event's full record live (#498). */
export function AuditLogSection({ tenantId, tenantName }: AuditLogSectionProps) {
  const { t } = useTranslation("tenants");
  const [fullOpen, setFullOpen] = useState(false);

  const latestQuery = useQuery({
    queryKey: ["tenant", tenantId, "audit", "latest"],
    queryFn: () => listTenantAudit(tenantId, { limit: LATEST }),
    enabled: !!tenantId,
  });

  const items = latestQuery.data?.items ?? [];
  const total = latestQuery.data?.total ?? 0;

  return (
    <ModalSection
      title={t("audit.title")}
      right={total > 0 ? <span className="text-xs text-default-400">{total}</span> : undefined}
    >
      <p className="-mt-2 text-xs leading-relaxed text-default-500">
        <Trans t={t} i18nKey="audit.intro" components={{ b: <span className="font-medium text-foreground" /> }} />
      </p>

      {latestQuery.isLoading ? (
        <div className="flex items-center justify-center py-10">
          <Spinner color="accent" size="md" />
        </div>
      ) : latestQuery.isError ? (
        <div className="rounded-2xl border border-danger/20 bg-danger/[0.06] p-4 text-center text-xs text-danger">
          {t("audit.loadError")}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-foreground/[0.06] bg-foreground/[0.02] p-6 text-center text-xs text-default-500">
          {t("audit.nothingYet")}
        </div>
      ) : (
        <>
          <ul className="rounded-2xl border border-foreground/[0.06]">
            {items.map((e) => {
              const at = new Date(e.created_at);
              return (
                // One line each from `sm` up; on a phone who / what and when
                // drop under the category and the action.
                <li
                  key={e.id}
                  className="grid grid-cols-[6.5rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 border-b border-foreground/[0.04] px-3 py-2 text-xs last:border-b-0 sm:grid-cols-[6.5rem_minmax(0,1.1fr)_minmax(0,1fr)_auto]"
                >
                  <CategoryChip category={e.category} className="justify-self-start" />
                  <span className="truncate font-mono text-foreground/90 max-sm:col-span-2">{e.action}</span>
                  <span className="flex min-w-0 gap-1.5 text-default-500 max-sm:col-span-2 max-sm:col-start-1 max-sm:row-start-2">
                    <ActorText event={e} compact className="text-foreground/80" />
                    {targetText(e) !== "—" && <span className="truncate">· {targetText(e)}</span>}
                  </span>
                  <Tooltip content={format(at, "PPpp", { locale: dateFnsLocale() })}>
                    <span className="cursor-default whitespace-nowrap text-right text-[11px] text-default-400 max-sm:col-start-3 max-sm:row-start-2">
                      {formatDistanceToNow(at, { addSuffix: true, locale: dateFnsLocale() })}
                    </span>
                  </Tooltip>
                </li>
              );
            })}
          </ul>
          <div>
            <Button type="button" size="sm" variant="outline" onPress={() => setFullOpen(true)}>
              {t("audit.showFull")}
            </Button>
          </div>
        </>
      )}

      <AuditLogModal
        isOpen={fullOpen}
        onClose={() => setFullOpen(false)}
        tenantId={tenantId}
        tenantName={tenantName}
      />
    </ModalSection>
  );
}
