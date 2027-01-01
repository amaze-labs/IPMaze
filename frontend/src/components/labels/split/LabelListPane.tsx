import { Link } from "react-router-dom";
import { Plus, Tag } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { Label } from "@/api/schemas";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { SplitListHead, listCount, splitListPane } from "@/components/common/SplitList";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { LabelBadge } from "../LabelBadge";

export interface LabelListPaneProps {
  labels: Label[];
  counts: Map<string, number>;
  /** Every label, before the search. */
  total: number;
  selectedId: string | null;
  canWrite: boolean;
  onCreate: () => void;
}

/** The labels, most-used first, each with the number of hosts carrying it. */
export function LabelListPane(p: LabelListPaneProps) {
  const { t } = useTranslation(["labels", "common"]);
  return (
    <section aria-label={t("page.listLabel")} className={splitListPane}>
      <div className="flex flex-col gap-2.5 border-b border-foreground/[0.06] px-4 pb-3 pt-4">
        <SplitListHead
          title={t("common:entities.labels")}
          count={listCount(p.labels.length, p.total, false)}
          action={
            <ReadOnlyTooltip show={!p.canWrite} whole>
              <Button
                size="sm"
                variant="outline"
                startContent={<Plus size={13} />}
                isDisabled={!p.canWrite}
                aria-label={t("list.add")}
                onPress={p.onCreate}
              >
                <span className="max-sm:hidden">{t("list.add")}</span>
              </Button>
            </ReadOnlyTooltip>
          }
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto py-1.5">
        {p.labels.length === 0 ? (
          <p className="flex items-center gap-2 px-4 py-6 text-sm text-default-400">
            <Tag size={14} aria-hidden /> {t("list.empty")}
          </p>
        ) : (
          p.labels.map((l) => {
            const n = p.counts.get(l.id) ?? 0;
            return (
              <Link
                key={l.id}
                to={`/labels/${l.id}`}
                aria-current={l.id === p.selectedId ? "page" : undefined}
                className={cn(
                  "flex items-center gap-3 border-l-2 px-4 py-2.5 transition-colors focus-visible:outline-none focus-visible:bg-foreground/[0.04]",
                  l.id === p.selectedId
                    ? "border-primary bg-primary/[0.09]"
                    : "border-transparent hover:bg-foreground/[0.02]"
                )}
              >
                <LabelBadge id={l.id} name={l.name} />
                <span className="min-w-0 flex-1 truncate text-xs text-default-400">{l.description}</span>
                <span className={cn("shrink-0 font-mono text-xs tabular-nums", n ? "text-foreground" : "text-default-400")}>
                  {t("common:counts.hosts", { count: n })}
                </span>
              </Link>
            );
          })
        )}
      </div>
    </section>
  );
}
