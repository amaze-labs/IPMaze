import { useEffect, useState } from "react";
import { Spinner, Table } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { format, formatDistanceToNow } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { AUDIT_CATEGORIES, AuditEvent } from "@/api/schemas";
import { listTenantAudit, listAuditActions } from "@/api/endpoints/audit";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";
import { Tooltip } from "@/components/ui/Tooltip";
import { Chip } from "@/components/common/Chip";
import { tableHead } from "@/components/common/Section";
import { ModalSection } from "@/components/ui/Modal";
import { dateFnsLocale } from "@/lib/dateLocale";

interface AuditLogSectionProps {
  tenantId: string;
}

const PAGE_SIZES = [25, 50, 100] as const;

const thClass = `h-9 py-0 bg-transparent rounded-none after:hidden whitespace-nowrap ${tableHead} border-b border-foreground/[0.06] px-3`;
const tdClass =
  "bg-transparent rounded-none py-2.5 px-3 text-sm border-b border-foreground/[0.04] align-top";

// security = amber (warning), application = accent (primary). No hex.
const CATEGORY_CLASS: Record<string, string> = {
  security: "border-warning/30 bg-warning/15 text-warning",
  application: "border-primary/30 bg-primary/15 text-primary",
};

function categoryChip(category: string, label: string) {
  return (
    <Chip mono uppercase tone="muted" className={CATEGORY_CLASS[category] ?? "bg-foreground/[0.06]"}>
      {label}
    </Chip>
  );
}

function targetText(e: AuditEvent): string {
  if (e.target_label) return e.target_label;
  if (e.target_type && e.target_id) return `${e.target_type} ${e.target_id.slice(0, 8)}`;
  if (e.target_type) return e.target_type;
  return "—";
}

export function AuditLogSection({ tenantId }: AuditLogSectionProps) {
  const { t } = useTranslation(["tenants", "common"]);
  const categoryLabel = (c: string) =>
    c === "security" || c === "application" ? t(`audit.categories.${c}`) : c;
  const [category, setCategory] = useState("");
  const [action, setAction] = useState("");
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [pageSize, setPageSize] = useState<number>(50);
  const [offset, setOffset] = useState(0);

  // Any filter / page-size change resets to the first page.
  useEffect(() => {
    setOffset(0);
  }, [category, action, since, until, pageSize]);

  const actionsQuery = useQuery({
    queryKey: ["tenant", tenantId, "audit", "actions"],
    queryFn: () => listAuditActions(tenantId),
    enabled: !!tenantId,
  });

  const filters = { category, action, since, until, pageSize, offset };
  const auditQuery = useQuery({
    queryKey: ["tenant", tenantId, "audit", filters],
    queryFn: () =>
      listTenantAudit(tenantId, {
        category: category || undefined,
        action: action || undefined,
        since: since || undefined,
        // Include the whole "until" day.
        until: until ? `${until}T23:59:59` : undefined,
        limit: pageSize,
        offset,
      }),
    enabled: !!tenantId,
  });

  const items = auditQuery.data?.items ?? [];
  const total = auditQuery.data?.total ?? 0;
  const actions = actionsQuery.data ?? [];

  const rangeStart = total === 0 ? 0 : offset + 1;
  const rangeEnd = Math.min(offset + pageSize, total);
  const canPrev = offset > 0;
  const canNext = offset + pageSize < total;

  return (
    <ModalSection title={t("audit.title")} right={total > 0 ? <span className="text-xs text-default-400">{total}</span> : undefined}>
      <p className="-mt-2 text-xs leading-relaxed text-default-500">
        <Trans
          t={t}
          i18nKey="audit.intro"
          components={{ b: <span className="text-foreground font-medium" /> }}
        />
      </p>

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
        <SelectInput
          aria-label={t("audit.category")}
          size="sm"
          label={t("audit.category")}
          className="sm:col-span-3"
          value={category || "all"}
          onChange={(k) =>
            setCategory(k == null || k === "all" ? "" : String(k))
          }
        >
          <SelectItem key="all" id="all" textValue={t("common:states.all")}>
            {t("common:states.all")}
          </SelectItem>
          {AUDIT_CATEGORIES.map((c) => (
            <SelectItem key={c} id={c} textValue={categoryLabel(c)}>
              {categoryLabel(c)}
            </SelectItem>
          ))}
        </SelectInput>

        <SelectInput
          aria-label={t("audit.action")}
          size="sm"
          label={t("audit.action")}
          className="sm:col-span-3"
          value={action || "all"}
          onChange={(k) => setAction(k == null || k === "all" ? "" : String(k))}
        >
          <SelectItem key="all" id="all" textValue={t("audit.allActions")}>
            {t("audit.allActions")}
          </SelectItem>
          {actions.map((a) => (
            <SelectItem key={a} id={a} textValue={a}>
              {a}
            </SelectItem>
          ))}
        </SelectInput>

        <TextInput
          aria-label={t("audit.fromAria")}
          type="date"
          size="sm"
          label={t("audit.from")}
          className="sm:col-span-2"
          value={since}
          onValueChange={setSince}
        />
        <TextInput
          aria-label={t("audit.toAria")}
          type="date"
          size="sm"
          label={t("audit.to")}
          className="sm:col-span-2"
          value={until}
          onValueChange={setUntil}
        />

        <SelectInput
          aria-label={t("audit.pageSize")}
          size="sm"
          label={t("audit.perPage")}
          className="sm:col-span-2"
          value={String(pageSize)}
          onChange={(k) => {
            if (k != null) setPageSize(Number(k));
          }}
        >
          {PAGE_SIZES.map((n) => (
            <SelectItem key={String(n)} id={String(n)} textValue={String(n)}>
              {String(n)}
            </SelectItem>
          ))}
        </SelectInput>
      </div>

      {auditQuery.isLoading ? (
        <div className="flex items-center justify-center py-10">
          <Spinner color="accent" size="md" />
        </div>
      ) : auditQuery.isError ? (
        <div className="rounded-2xl bg-danger/[0.06] border border-danger/20 p-4 text-center text-xs text-danger">
          {t("audit.loadError")}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-6 text-center text-xs text-default-500">
          {t("audit.empty")}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-foreground/[0.06]">
          <Table variant="secondary" className="min-w-full">
            <Table.ScrollContainer>
              <Table.Content aria-label={t("audit.title")} className="min-w-[640px]">
                <Table.Header className="[&>tr]:bg-foreground/[0.03]">
                  <Table.Column id="time" isRowHeader className={thClass}>
                    {t("audit.time")}
                  </Table.Column>
                  <Table.Column id="category" className={thClass}>
                    {t("audit.category")}
                  </Table.Column>
                  <Table.Column id="action" className={thClass}>
                    {t("audit.action")}
                  </Table.Column>
                  <Table.Column id="actor" className={thClass}>
                    {t("audit.actor")}
                  </Table.Column>
                  <Table.Column id="target" className={thClass}>
                    {t("audit.target")}
                  </Table.Column>
                  <Table.Column id="meta" className={thClass}>
                    {t("audit.statusIp")}
                  </Table.Column>
                </Table.Header>
                <Table.Body items={items}>
                  {(e) => (
                    <Table.Row id={e.id}>
                      <Table.Cell className={tdClass}>
                        <Tooltip
                          content={format(new Date(e.created_at), "PPpp", { locale: dateFnsLocale() })}
                        >
                          <span className="text-xs text-default-500 whitespace-nowrap cursor-default">
                            {formatDistanceToNow(new Date(e.created_at), {
                              addSuffix: true,
                              locale: dateFnsLocale(),
                            })}
                          </span>
                        </Tooltip>
                      </Table.Cell>
                      <Table.Cell className={tdClass}>
                        {categoryChip(e.category, categoryLabel(e.category))}
                      </Table.Cell>
                      <Table.Cell className={tdClass}>
                        <span className="font-mono text-xs text-foreground/90">
                          {e.action}
                        </span>
                      </Table.Cell>
                      <Table.Cell className={tdClass}>
                        <div className="flex flex-col">
                          <span className="text-xs text-foreground/90 truncate max-w-[180px]">
                            {e.actor_label}
                          </span>
                          {e.actor_token_id && (
                            <span className="text-[10px] uppercase tracking-wider text-default-400">
                              {t("audit.serviceAccount")}
                            </span>
                          )}
                        </div>
                      </Table.Cell>
                      <Table.Cell className={tdClass}>
                        <span className="text-xs text-default-500 truncate max-w-[200px] inline-block align-bottom">
                          {targetText(e)}
                        </span>
                      </Table.Cell>
                      <Table.Cell className={tdClass}>
                        <span className="text-[11px] text-default-400 font-mono whitespace-nowrap">
                          {[e.status, e.ip].filter((v) => v != null).join(" · ") ||
                            "—"}
                        </span>
                      </Table.Cell>
                    </Table.Row>
                  )}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
        </div>
      )}

      {/* Pagination */}
      {total > 0 && (
        <div className="flex items-center justify-between gap-3 pl-0.5">
          <span className="text-[11px] text-default-500 font-mono tabular-nums">
            {t("audit.range", { start: rangeStart, end: rangeEnd, total })}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="tertiary"
              isIconOnly
              className="rounded-full bg-foreground/[0.04] border border-foreground/[0.06]"
              isDisabled={!canPrev}
              onPress={() => setOffset((o) => Math.max(0, o - pageSize))}
              aria-label={t("audit.previousPage")}
            >
              <ChevronLeft size={15} />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="tertiary"
              isIconOnly
              className="rounded-full bg-foreground/[0.04] border border-foreground/[0.06]"
              isDisabled={!canNext}
              onPress={() => setOffset((o) => o + pageSize)}
              aria-label={t("audit.nextPage")}
            >
              <ChevronRight size={15} />
            </Button>
          </div>
        </div>
      )}
    </ModalSection>
  );
}
