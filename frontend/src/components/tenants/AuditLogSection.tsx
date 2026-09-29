import { useEffect, useState } from "react";
import { Chip, Spinner, Table } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { format, formatDistanceToNow } from "date-fns";
import { ChevronLeft, ChevronRight, ScrollText } from "lucide-react";

import { AUDIT_CATEGORIES, AuditEvent } from "@/api/schemas";
import { listTenantAudit, listAuditActions } from "@/api/endpoints/audit";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";
import { Tooltip } from "@/components/ui/Tooltip";

interface AuditLogSectionProps {
  tenantId: string;
}

const PAGE_SIZES = [25, 50, 100] as const;

const thClass =
  "h-9 py-0 bg-transparent rounded-none after:hidden whitespace-nowrap text-[10px] uppercase tracking-[0.16em] font-medium text-default-400 border-b border-foreground/[0.06] px-3";
const tdClass =
  "bg-transparent rounded-none py-2.5 px-3 text-sm border-b border-foreground/[0.04] align-top";

// security = amber (warning), application = accent (primary). No hex.
const CATEGORY_CHIP: Record<string, { base: string; content: string }> = {
  security: {
    base: "h-5 bg-warning/15 border border-warning/30",
    content:
      "text-[9px] font-mono uppercase tracking-wider px-1.5 text-warning font-medium",
  },
  application: {
    base: "h-5 bg-primary/15 border border-primary/30",
    content:
      "text-[9px] font-mono uppercase tracking-wider px-1.5 text-primary font-medium",
  },
};

function categoryChip(category: string) {
  const c = CATEGORY_CHIP[category] ?? {
    base: "h-5 bg-foreground/[0.06] border border-foreground/[0.10]",
    content:
      "text-[9px] font-mono uppercase tracking-wider px-1.5 text-default-400 font-medium",
  };
  return (
    <Chip size="sm" variant="soft" className={`rounded-full ${c.base}`}>
      <Chip.Label className={c.content}>{category}</Chip.Label>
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
    <section className="rounded-2xl bg-content1/40 border border-foreground/[0.06] p-5 sm:p-6">
      <div className="flex items-center gap-2 mb-1">
        <ScrollText size={16} className="text-primary" />
        <h2 className="text-sm font-semibold tracking-tight">
          Audit log{" "}
          <span className="text-default-400 font-mono">
            {total > 0 ? total : ""}
          </span>
        </h2>
      </div>
      <p className="text-xs leading-relaxed text-default-500 mb-5 pl-0.5">
        Read-only activity for this tenant. Account-level events (logins,
        password &amp; API-token changes) by{" "}
        <span className="text-foreground font-medium">members of this tenant</span>{" "}
        appear here too.
      </p>

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 mb-4">
        <SelectInput
          aria-label="Category"
          size="sm"
          label="Category"
          value={category || "all"}
          onChange={(k) =>
            setCategory(k == null || k === "all" ? "" : String(k))
          }
        >
          <SelectItem key="all" id="all" textValue="All">
            All
          </SelectItem>
          {AUDIT_CATEGORIES.map((c) => (
            <SelectItem key={c} id={c} textValue={c}>
              {c}
            </SelectItem>
          ))}
        </SelectInput>

        <SelectInput
          aria-label="Action"
          size="sm"
          label="Action"
          value={action || "all"}
          onChange={(k) => setAction(k == null || k === "all" ? "" : String(k))}
        >
          <SelectItem key="all" id="all" textValue="All actions">
            All actions
          </SelectItem>
          {actions.map((a) => (
            <SelectItem key={a} id={a} textValue={a}>
              {a}
            </SelectItem>
          ))}
        </SelectInput>

        <TextInput
          aria-label="From date"
          type="date"
          size="sm"
          label="From"
          value={since}
          onValueChange={setSince}
        />
        <TextInput
          aria-label="To date"
          type="date"
          size="sm"
          label="To"
          value={until}
          onValueChange={setUntil}
        />

        <SelectInput
          aria-label="Page size"
          size="sm"
          label="Per page"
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
          Couldn't load the audit log.
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-6 text-center text-xs text-default-500">
          No events match these filters.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-foreground/[0.06]">
          <Table variant="secondary" className="min-w-full">
            <Table.ScrollContainer>
              <Table.Content aria-label="Audit log" className="min-w-[640px]">
                <Table.Header className="[&>tr]:bg-foreground/[0.03]">
                  <Table.Column id="time" isRowHeader className={thClass}>
                    Time
                  </Table.Column>
                  <Table.Column id="category" className={thClass}>
                    Category
                  </Table.Column>
                  <Table.Column id="action" className={thClass}>
                    Action
                  </Table.Column>
                  <Table.Column id="actor" className={thClass}>
                    Actor
                  </Table.Column>
                  <Table.Column id="target" className={thClass}>
                    Target
                  </Table.Column>
                  <Table.Column id="meta" className={thClass}>
                    Status / IP
                  </Table.Column>
                </Table.Header>
                <Table.Body items={items}>
                  {(e) => (
                    <Table.Row id={e.id}>
                      <Table.Cell className={tdClass}>
                        <Tooltip
                          content={format(new Date(e.created_at), "PPpp")}
                        >
                          <span className="text-xs text-default-500 whitespace-nowrap cursor-default">
                            {formatDistanceToNow(new Date(e.created_at), {
                              addSuffix: true,
                            })}
                          </span>
                        </Tooltip>
                      </Table.Cell>
                      <Table.Cell className={tdClass}>
                        {categoryChip(e.category)}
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
                              service account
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
        <div className="flex items-center justify-between gap-3 mt-3 pl-0.5">
          <span className="text-[11px] text-default-500 font-mono tabular-nums">
            {rangeStart}–{rangeEnd} of {total}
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
              aria-label="Previous page"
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
              aria-label="Next page"
            >
              <ChevronRight size={15} />
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
