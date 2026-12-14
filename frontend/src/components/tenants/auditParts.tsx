import { useTranslation } from "react-i18next";

import { AuditEvent } from "@/api/schemas";
import { Chip } from "@/components/common/Chip";

// The pieces the Audit log tab's latest events and the full log modal draw
// the same way.

// security = amber (warning), application = accent (primary). No hex.
const CATEGORY_CLASS: Record<string, string> = {
  security: "border-warning/30 bg-warning/15 text-warning",
  application: "border-primary/30 bg-primary/15 text-primary",
};

export function useCategoryLabel() {
  const { t } = useTranslation("tenants");
  return (c: string) =>
    c === "security" || c === "application" ? t(`audit.categories.${c}`) : c;
}

export function CategoryChip({ category, className = "" }: { category: string; className?: string }) {
  const label = useCategoryLabel();
  return (
    <Chip mono uppercase tone="muted" className={`${CATEGORY_CLASS[category] ?? "bg-foreground/[0.06]"} ${className}`}>
      {label(category)}
    </Chip>
  );
}

export function targetText(e: AuditEvent): string {
  if (e.target_label) return e.target_label;
  if (e.target_type && e.target_id) return `${e.target_type} ${e.target_id.slice(0, 8)}`;
  if (e.target_type) return e.target_type;
  return "—";
}

/** Who did it: the actor's label, and a service-account tag after it when
 *  the event came from an `ipmzt_` token (`compact` leaves the tag out: the
 *  `svc:` label already says it where room is short). */
export function ActorText({ event, compact, className = "" }: { event: AuditEvent; compact?: boolean; className?: string }) {
  const { t } = useTranslation("tenants");
  return (
    <span className={`inline-flex min-w-0 items-baseline gap-1.5 ${className}`}>
      <span className="truncate">{event.actor_label}</span>
      {event.actor_token_id && !compact && (
        <span className="shrink-0 text-[10px] uppercase tracking-wider text-default-400">
          {t("audit.serviceAccount")}
        </span>
      )}
    </span>
  );
}
