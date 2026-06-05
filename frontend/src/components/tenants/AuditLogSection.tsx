import { useEffect, useState } from "react";
import {
  Button,
  Chip,
  Input,
  Select,
  SelectItem,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableColumn,
  TableHeader,
  TableRow,
  Tooltip,
} from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { format, formatDistanceToNow } from "date-fns";
import { ChevronLeft, ChevronRight, ScrollText } from "lucide-react";

import { AUDIT_CATEGORIES, AuditEvent } from "@/api/schemas";
import { listTenantAudit, listAuditActions } from "@/api/endpoints/audit";

interface AuditLogSectionProps {
  tenantId: string;
}

const PAGE_SIZES = [25, 50, 100] as const;

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};
const triggerClassNames = { trigger: inputClassNames.inputWrapper };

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
    <Chip size="sm" variant="flat" classNames={{ base: c.base, content: c.content }}>
      {category}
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
    <section className="rounded-2xl bg-content1/40 border border-foreground/[0.06] p-5 sm:p-6 mb-6">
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
        <Select
          aria-label="Category"
          variant="bordered"
          radius="md"
          size="sm"
          label="Category"
          labelPlacement="outside"
          selectedKeys={[category || "all"]}
          onChange={(e) =>
            setCategory(e.target.value === "all" ? "" : e.target.value)
          }
          disallowEmptySelection
          classNames={triggerClassNames}
        >
          {[
            <SelectItem key="all">All</SelectItem>,
            ...AUDIT_CATEGORIES.map((c) => <SelectItem key={c}>{c}</SelectItem>),
          ]}
        </Select>

        <Select
          aria-label="Action"
          variant="bordered"
          radius="md"
          size="sm"
          label="Action"
          labelPlacement="outside"
          selectedKeys={[action || "all"]}
          onChange={(e) =>
            setAction(e.target.value === "all" ? "" : e.target.value)
          }
          disallowEmptySelection
          classNames={triggerClassNames}
        >
          {[
            <SelectItem key="all">All actions</SelectItem>,
            ...actions.map((a) => <SelectItem key={a}>{a}</SelectItem>),
          ]}
        </Select>

        <Input
          aria-label="From date"
          type="date"
          size="sm"
          label="From"
          labelPlacement="outside"
          value={since}
          onValueChange={setSince}
          variant="bordered"
          radius="md"
          classNames={inputClassNames}
        />
        <Input
          aria-label="To date"
          type="date"
          size="sm"
          label="To"
          labelPlacement="outside"
          value={until}
          onValueChange={setUntil}
          variant="bordered"
          radius="md"
          classNames={inputClassNames}
        />

        <Select
          aria-label="Page size"
          variant="bordered"
          radius="md"
          size="sm"
          label="Per page"
          labelPlacement="outside"
          selectedKeys={[String(pageSize)]}
          onChange={(e) => setPageSize(Number(e.target.value))}
          disallowEmptySelection
          classNames={triggerClassNames}
        >
          {PAGE_SIZES.map((n) => (
            <SelectItem key={String(n)}>{String(n)}</SelectItem>
          ))}
        </Select>
      </div>

      {auditQuery.isLoading ? (
        <div className="flex items-center justify-center py-10">
          <Spinner color="primary" size="md" />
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
          <Table
            aria-label="Audit log"
            removeWrapper
            classNames={{
              base: "min-w-full",
              table: "min-w-[640px]",
              thead: "[&>tr]:first:!shadow-none [&>tr]:bg-foreground/[0.03]",
              th: "h-9 bg-transparent text-[10px] uppercase tracking-[0.16em] font-medium text-default-400 border-b border-foreground/[0.06] px-3",
              td: "py-2.5 px-3 text-sm border-b border-foreground/[0.04] align-top",
              tr: "data-[odd=true]:bg-transparent",
            }}
          >
            <TableHeader>
              <TableColumn key="time">Time</TableColumn>
              <TableColumn key="category">Category</TableColumn>
              <TableColumn key="action">Action</TableColumn>
              <TableColumn key="actor">Actor</TableColumn>
              <TableColumn key="target">Target</TableColumn>
              <TableColumn key="meta">Status / IP</TableColumn>
            </TableHeader>
            <TableBody items={items}>
              {(e) => (
                <TableRow key={e.id}>
                  <TableCell>
                    <Tooltip
                      content={format(new Date(e.created_at), "PPpp")}
                      delay={300}
                      radius="md"
                      classNames={{
                        content:
                          "bg-content1/95 border border-foreground/[0.08]",
                      }}
                    >
                      <span className="text-xs text-default-500 whitespace-nowrap cursor-default">
                        {formatDistanceToNow(new Date(e.created_at), {
                          addSuffix: true,
                        })}
                      </span>
                    </Tooltip>
                  </TableCell>
                  <TableCell>{categoryChip(e.category)}</TableCell>
                  <TableCell>
                    <span className="font-mono text-xs text-foreground/90">
                      {e.action}
                    </span>
                  </TableCell>
                  <TableCell>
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
                  </TableCell>
                  <TableCell>
                    <span className="text-xs text-default-500 truncate max-w-[200px] inline-block align-bottom">
                      {targetText(e)}
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className="text-[11px] text-default-400 font-mono whitespace-nowrap">
                      {[e.status, e.ip].filter((v) => v != null).join(" · ") ||
                        "—"}
                    </span>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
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
              variant="flat"
              isIconOnly
              radius="full"
              className="bg-foreground/[0.04] border border-foreground/[0.06]"
              isDisabled={!canPrev}
              onPress={() => setOffset((o) => Math.max(0, o - pageSize))}
              aria-label="Previous page"
            >
              <ChevronLeft size={15} />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="flat"
              isIconOnly
              radius="full"
              className="bg-foreground/[0.04] border border-foreground/[0.06]"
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
