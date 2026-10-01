import type { RefObject } from "react";
import { Link } from "react-router-dom";
import { Plus, Search, Tag } from "lucide-react";

import type { Label } from "@/api/schemas";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { TextInput } from "@/components/ui/fields";
import { cn, plural } from "@/lib/utils";
import { LabelBadge } from "../LabelBadge";

export interface LabelListPaneProps {
  labels: Label[];
  counts: Map<string, number>;
  totalHosts: number;
  selectedId: string | null;
  search: string;
  onSearch: (q: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  canWrite: boolean;
  onCreate: () => void;
}

/** The labels, most-used first, each with the number of hosts carrying it. */
export function LabelListPane(p: LabelListPaneProps) {
  return (
    <section
      aria-label="Label list"
      className="flex h-full min-h-0 w-full flex-col bg-content1 md:w-[360px] md:shrink-0 md:border-r md:border-foreground/[0.06]"
    >
      <div className="flex flex-col gap-2.5 border-b border-foreground/[0.06] px-4 pb-3 pt-4">
        <div className="flex items-center gap-2">
          <h1 className="text-base font-semibold">Labels</h1>
          <span className="text-xs text-default-400">
            {p.labels.length} on {plural(p.totalHosts, "host")}
          </span>
          <ReadOnlyTooltip show={!p.canWrite}>
            <Button
              size="sm"
              variant="outline"
              className="ml-auto"
              startContent={<Plus size={13} />}
              isDisabled={!p.canWrite}
              onPress={p.onCreate}
            >
              Add label
            </Button>
          </ReadOnlyTooltip>
        </div>
        <TextInput
          ref={p.searchRef}
          aria-label="Search labels"
          placeholder="Label, description or host"
          value={p.search}
          onValueChange={p.onSearch}
          isClearable
          size="sm"
          startContent={<Search size={14} />}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto py-1.5">
        {p.labels.length === 0 ? (
          <p className="flex items-center gap-2 px-4 py-6 text-sm text-default-400">
            <Tag size={14} aria-hidden /> {p.search ? "No label matches." : "No labels yet."}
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
                  {plural(n, "host")}
                </span>
              </Link>
            );
          })
        )}
      </div>
    </section>
  );
}
