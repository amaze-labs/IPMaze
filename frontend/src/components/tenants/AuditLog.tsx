import { useState, type ReactNode } from "react";
import { Spinner } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { format, formatDistanceToNow } from "date-fns";
import { ChevronDown, ChevronLeft, ChevronRight, History } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { AUDIT_CATEGORIES, AuditEvent } from "@/api/schemas";
import { listTenantAudit, listAuditActions } from "@/api/endpoints/audit";
import { listTenantMembers } from "@/api/endpoints/tenants";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";
import { ModalSection } from "@/components/ui/Modal";
import { CopyableValue } from "@/components/common/CopyableValue";
import { tableHead } from "@/components/common/Section";
import { dateFnsLocale } from "@/lib/dateLocale";
import { ActorText, CategoryChip, targetText, useCategoryLabel } from "@/components/tenants/auditParts";

const PAGE_SIZES = [25, 50, 100] as const;

// Time · Category · Action · Actor · Target · Status / IP · chevron. Columns only
// where the log itself has the room, whatever the window's width (#765).
const COLUMNS =
  "@3xl:grid @3xl:grid-cols-[9.5rem_6.5rem_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.1fr)_8.5rem_1rem] @3xl:items-center @3xl:gap-3";

interface Filters {
  category: string;
  action: string;
  actor: string;
  since: string;
  until: string;
}

const NO_FILTERS: Filters = { category: "", action: "", actor: "", since: "", until: "" };

/** The whole audit log of a workspace, in the settings page's Audit log tab
 *  (#498, #510): filters, pages, and every event opening to its full
 *  record. */
export function AuditLog({ tenantId }: { tenantId: string }) {
  const { t } = useTranslation(["tenants", "common"]);
  const categoryLabel = useCategoryLabel();
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [pageSize, setPageSize] = useState<number>(50);
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<Set<string>>(() => new Set());

  // Any filter or page-size change goes back to the first page.
  const setFilter = (key: keyof Filters, value: string) => {
    setFilters((f) => ({ ...f, [key]: value }));
    setOffset(0);
  };
  const filtered = Object.values(filters).some(Boolean);

  const actionsQuery = useQuery({
    queryKey: ["tenant", tenantId, "audit", "actions"],
    queryFn: () => listAuditActions(tenantId),
    enabled: !!tenantId,
  });
  // The Members tab's query: the actor filter offers the current members.
  const membersQuery = useQuery({
    queryKey: ["tenant", tenantId, "members"],
    queryFn: () => listTenantMembers(tenantId),
    enabled: !!tenantId,
  });

  const auditQuery = useQuery({
    queryKey: ["tenant", tenantId, "audit", { ...filters, pageSize, offset }],
    queryFn: () =>
      listTenantAudit(tenantId, {
        category: filters.category || undefined,
        action: filters.action || undefined,
        actor_user_id: filters.actor || undefined,
        since: filters.since || undefined,
        // Include the whole "until" day.
        until: filters.until ? `${filters.until}T23:59:59` : undefined,
        limit: pageSize,
        offset,
      }),
    enabled: !!tenantId,
    // The page before, while the next loads — of THIS workspace (#539).
    placeholderData: (prev, query) => (query?.queryKey[1] === tenantId ? prev : undefined),
  });

  const items = auditQuery.data?.items ?? [];
  const total = auditQuery.data?.total ?? 0;
  const actions = actionsQuery.data ?? [];
  const members = [...(membersQuery.data ?? [])].sort((a, b) => a.username.localeCompare(b.username));

  const rangeStart = total === 0 ? 0 : offset + 1;
  const rangeEnd = Math.min(offset + pageSize, total);
  const canPrev = offset > 0;
  const canNext = offset + pageSize < total;

  const toggle = (id: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <ModalSection
      icon={History}
      title={t("audit.title")}
      right={total > 0 ? <span className="text-xs text-default-400">{total}</span> : undefined}
    >
      <p className="-mt-2 max-w-3xl text-xs leading-relaxed text-default-500">
        <Trans t={t} i18nKey="audit.intro" components={{ b: <span className="font-medium text-foreground" /> }} />
      </p>

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
        <SelectInput
          aria-label={t("audit.category")}
          size="sm"
          label={t("audit.category")}
          value={filters.category || "all"}
          onChange={(k) => setFilter("category", k == null || k === "all" ? "" : String(k))}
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
          value={filters.action || "all"}
          onChange={(k) => setFilter("action", k == null || k === "all" ? "" : String(k))}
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

        <SelectInput
          aria-label={t("audit.actor")}
          size="sm"
          label={t("audit.actor")}
          className="col-span-2 lg:col-span-1"
          value={filters.actor || "all"}
          onChange={(k) => setFilter("actor", k == null || k === "all" ? "" : String(k))}
        >
          <SelectItem key="all" id="all" textValue={t("audit.allActors")}>
            {t("audit.allActors")}
          </SelectItem>
          {members.map((m) => (
            <SelectItem key={m.user_id} id={m.user_id} textValue={m.username}>
              {m.username}
            </SelectItem>
          ))}
        </SelectInput>

        <TextInput
          aria-label={t("audit.fromAria")}
          type="date"
          size="sm"
          label={t("audit.from")}
          value={filters.since}
          onValueChange={(v) => setFilter("since", v)}
        />
        <TextInput
          aria-label={t("audit.toAria")}
          type="date"
          size="sm"
          label={t("audit.to")}
          value={filters.until}
          onValueChange={(v) => setFilter("until", v)}
        />
      </div>

      <div className="flex min-h-8 items-center justify-between gap-3">
        <span className="text-xs text-default-500">
          {auditQuery.data ? t("audit.eventCount", { count: total }) : null}
        </span>
        {filtered && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onPress={() => {
              setFilters(NO_FILTERS);
              setOffset(0);
            }}
          >
            {t("audit.clearFilters")}
          </Button>
        )}
      </div>

      {auditQuery.isLoading ? (
        <div className="flex items-center justify-center py-16">
          <Spinner color="accent" size="md" />
        </div>
      ) : auditQuery.isError ? (
        <div className="rounded-2xl border border-danger/20 bg-danger/[0.06] p-4 text-center text-xs text-danger">
          {t("audit.loadError")}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-foreground/[0.06] bg-foreground/[0.02] p-6 text-center text-xs text-default-500">
          {filtered ? t("audit.empty") : t("audit.nothingYet")}
        </div>
      ) : (
        <div className="@container rounded-2xl border border-foreground/[0.06]">
          <div
            className={`hidden h-9 border-b border-foreground/[0.06] bg-foreground/[0.03] px-3 ${tableHead} ${COLUMNS} rounded-t-2xl`}
          >
            <span>{t("audit.time")}</span>
            <span>{t("audit.category")}</span>
            <span>{t("audit.action")}</span>
            <span>{t("audit.actor")}</span>
            <span>{t("audit.target")}</span>
            <span>{t("audit.statusIp")}</span>
            <span />
          </div>
          <ul>
            {items.map((e) => (
              <AuditRow key={e.id} event={e} isOpen={open.has(e.id)} onToggle={() => toggle(e.id)} />
            ))}
          </ul>
        </div>
      )}
      {total > 0 && (
        <div className="flex items-center justify-between gap-3">
          <span className="font-mono text-[11px] tabular-nums text-default-500">
            {t("audit.range", { start: rangeStart, end: rangeEnd, total })}
          </span>
          <div className="flex items-center gap-2">
            <span className="hidden text-xs text-default-500 sm:inline">{t("audit.perPage")}</span>
            <SelectInput
              aria-label={t("audit.pageSize")}
              size="sm"
              className="hidden w-24 sm:block"
              value={String(pageSize)}
              onChange={(k) => {
                if (k == null) return;
                setPageSize(Number(k));
                setOffset(0);
              }}
            >
              {PAGE_SIZES.map((n) => (
                <SelectItem key={String(n)} id={String(n)} textValue={String(n)}>
                  {String(n)}
                </SelectItem>
              ))}
            </SelectInput>
            <Button
              type="button"
              size="sm"
              variant="tertiary"
              isIconOnly
              className="rounded-full border border-foreground/[0.06] bg-foreground/[0.04]"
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
              className="rounded-full border border-foreground/[0.06] bg-foreground/[0.04]"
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

function statusIp(e: AuditEvent) {
  return [e.status, e.ip].filter((v) => v != null).join(" · ") || "—";
}

/** One event: a row that opens to its full record. */
function AuditRow({ event: e, isOpen, onToggle }: { event: AuditEvent; isOpen: boolean; onToggle: () => void }) {
  const at = new Date(e.created_at);
  const when = format(at, "Pp", { locale: dateFnsLocale() });
  const detailId = `audit-${e.id}`;

  return (
    <li className="border-b border-foreground/[0.04] last:border-b-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        aria-controls={detailId}
        className={`flex w-full flex-col gap-1 px-3 py-2.5 text-left text-xs transition-colors hover:bg-foreground/[0.03] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/50 ${COLUMNS} ${isOpen ? "bg-foreground/[0.03]" : ""}`}
      >
        {/* Narrow: action first, the rest on two muted lines. */}
        <span className="font-mono tabular-nums text-default-500 @max-3xl:order-3 @max-3xl:text-[11px]">{when}</span>
        <span className="flex items-center gap-2 @max-3xl:order-1">
          <CategoryChip category={e.category} />
          <span className="truncate font-mono text-foreground/90 @3xl:hidden">{e.action}</span>
        </span>
        <span className="hidden truncate font-mono text-foreground/90 @3xl:block">{e.action}</span>
        <span className="flex min-w-0 gap-1.5 text-foreground/90 @max-3xl:order-2 @max-3xl:flex-wrap">
          <ActorText event={e} compact />
          {targetText(e) !== "—" && <span className="truncate text-default-500 @3xl:hidden">· {targetText(e)}</span>}
        </span>
        <span className="hidden truncate text-default-500 @3xl:block">{targetText(e)}</span>
        <span className="truncate font-mono text-[11px] text-default-400 @max-3xl:order-4">{statusIp(e)}</span>
        <ChevronDown
          size={14}
          aria-hidden
          className={`hidden text-default-400 transition-transform @3xl:block ${isOpen ? "rotate-180" : ""}`}
        />
      </button>
      {isOpen && <AuditDetail id={detailId} event={e} at={at} />}
    </li>
  );
}

function AuditDetail({ id, event: e, at }: { id: string; event: AuditEvent; at: Date }) {
  const { t } = useTranslation("tenants");
  const locale = dateFnsLocale();
  const request = [e.method, e.path].filter(Boolean).join(" ");
  const metadata = e.event_metadata && Object.keys(e.event_metadata).length > 0 ? e.event_metadata : null;

  const rows: [string, ReactNode][] = [
    [
      t("audit.detail.when"),
      <span>
        <span className="font-mono tabular-nums">{format(at, "PPpp", { locale })}</span>
        <span className="text-default-400"> · {formatDistanceToNow(at, { addSuffix: true, locale })}</span>
      </span>,
    ],
    [t("audit.action"), <span className="font-mono">{e.action}</span>],
    [t("audit.actor"), <ActorText event={e} />],
  ];
  if (e.actor_user_id) {
    rows.push([t("audit.detail.actorId"), <CopyableValue value={e.actor_user_id} kind={t("audit.detail.actorId")} className="font-mono" />]);
  }
  if (e.actor_token_id) {
    rows.push([t("audit.detail.tokenId"), <CopyableValue value={e.actor_token_id} kind={t("audit.detail.tokenId")} className="font-mono" />]);
  }
  if (e.target_type || e.target_label) {
    rows.push([
      t("audit.target"),
      <span>
        {e.target_label ?? "—"}
        {e.target_type && <span className="text-default-400"> · {e.target_type}</span>}
      </span>,
    ]);
  }
  if (e.target_id) {
    rows.push([t("audit.detail.targetId"), <CopyableValue value={e.target_id} kind={t("audit.detail.targetId")} className="font-mono" />]);
  }
  if (request) rows.push([t("audit.detail.request"), <span className="break-all font-mono">{request}</span>]);
  if (e.status != null) rows.push([t("audit.detail.status"), <span className="font-mono">{e.status}</span>]);
  if (e.ip) rows.push([t("audit.detail.ip"), <CopyableValue value={e.ip} kind={t("audit.detail.ip")} className="font-mono" />]);
  if (e.request_id) {
    rows.push([t("audit.detail.requestId"), <CopyableValue value={e.request_id} kind={t("audit.detail.requestId")} className="font-mono" />]);
  }

  return (
    <div id={id} className="border-t border-foreground/[0.04] bg-foreground/[0.02] px-3 py-3 text-xs">
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-[8rem_minmax(0,1fr)]">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className={`${tableHead} pt-0.5`}>{label}</dt>
            <dd className="min-w-0 text-foreground/90 max-sm:mb-1">{value}</dd>
          </div>
        ))}
        {metadata && (
          <div className="contents">
            <dt className={`${tableHead} pt-0.5`}>{t("audit.detail.metadata")}</dt>
            <dd className="min-w-0">
              <pre className="overflow-x-auto rounded-xl border border-foreground/[0.06] bg-background/60 p-3 font-mono text-[11px] leading-relaxed text-foreground/90">
                {JSON.stringify(metadata, null, 2)}
              </pre>
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}
