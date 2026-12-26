import { useMemo } from "react";
import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { NotebookText, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { Page } from "@/api/schemas";
import { Chip } from "@/components/common/Chip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { SplitListHead, listCount, splitListPane } from "@/components/common/SplitList";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { getPageDraft, NEW_PAGE, useHasPageDraft } from "@/lib/pageDrafts";
import { headings } from "@/lib/pageText";
import { dateFnsLocale } from "@/lib/dateLocale";

/** The selected page's headings, under its row: the way around a long one. */
function Outline({ page }: { page: Page }) {
  const { t } = useTranslation("pages");
  const shown = useMemo(() => {
    const all = headings(page.body).filter((h) => h.text);
    const top = Math.min(...all.map((h) => h.level));
    return all.filter((h) => h.level <= top + 1).map((h) => ({ ...h, depth: h.level - top }));
  }, [page.body]);
  if (!shown.length) return null;
  return (
    <nav aria-label={t("list.outline")} className="pb-2.5 pl-4 pr-3 max-md:hidden">
      {shown.map((h) => (
        <Link
          key={h.id}
          to={{ hash: `#${h.id}` }}
          className={cn(
            "block truncate border-l border-foreground/[0.1] py-1 text-[12.5px] text-default-500 hover:text-foreground focus-visible:text-foreground focus-visible:outline-none",
            h.depth ? "pl-6" : "pl-3",
          )}
        >
          {h.text}
        </Link>
      ))}
    </nav>
  );
}

function Row({ page, on, scope }: { page: Page; on: boolean; scope: string | null }) {
  const { t } = useTranslation("pages");
  const unsaved = useHasPageDraft(scope, page.id);
  return (
    <div className={cn("border-l-2 transition-colors", on ? "border-primary bg-primary/[0.09]" : "border-transparent hover:bg-foreground/[0.02]")}>
      <Link
        to={`/pages/${page.id}`}
        aria-current={on ? "page" : undefined}
        className="block px-4 py-2.5 focus-visible:bg-foreground/[0.04] focus-visible:outline-none"
      >
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{page.title}</span>
          {unsaved && <Chip tone="warning">{t("draft.chip")}</Chip>}
        </span>
        <span className="mt-0.5 block text-[11.5px] text-default-400">
          {t("list.updated", { ago: formatDistanceToNow(new Date(page.updated_at), { addSuffix: true, locale: dateFnsLocale() }) })}
        </span>
      </Link>
      {on && <Outline page={page} />}
    </div>
  );
}

/** The pages, by title; one being written comes first. */
export function PageListPane({
  pages,
  selectedId,
  scope,
  canWrite,
  onCreate,
}: {
  pages: Page[];
  selectedId: string | null;
  scope: string | null;
  canWrite: boolean;
  onCreate: () => void;
}) {
  const { t } = useTranslation(["pages", "common"]);
  const writingNew = useHasPageDraft(scope, NEW_PAGE) || selectedId === NEW_PAGE;
  return (
    <section aria-label={t("list.label")} className={splitListPane}>
      <div className="border-b border-foreground/[0.06] px-4 pb-3 pt-4">
        <SplitListHead
          title={t("common:entities.documentation")}
          count={listCount(pages.length, pages.length, false)}
          action={
            <ReadOnlyTooltip show={!canWrite}>
              <Button size="sm" variant="outline" startContent={<Plus size={13} />} isDisabled={!canWrite} aria-label={t("list.add")} onPress={onCreate}>
                <span className="max-sm:hidden">{t("list.add")}</span>
              </Button>
            </ReadOnlyTooltip>
          }
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1.5">
        {pages.length === 0 && !writingNew && (
          <p className="flex items-center gap-2 px-4 py-6 text-sm text-default-400">
            <NotebookText size={14} aria-hidden /> {t("list.empty")}
          </p>
        )}
        {writingNew && canWrite && (
          <Link
            to={`/pages/${NEW_PAGE}`}
            aria-current={selectedId === NEW_PAGE ? "page" : undefined}
            className={cn(
              "flex items-center gap-2 border-l-2 px-4 py-2.5 focus-visible:bg-foreground/[0.04] focus-visible:outline-none",
              selectedId === NEW_PAGE ? "border-primary bg-primary/[0.09]" : "border-transparent hover:bg-foreground/[0.02]",
            )}
          >
            <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium italic">{getPageDraft(scope, NEW_PAGE)?.title.trim() || t("editor.newPage")}</span>
            <Chip tone="warning">{t("draft.chip")}</Chip>
          </Link>
        )}
        {pages.map((p) => (
          <Row key={p.id} page={p} on={p.id === selectedId} scope={scope} />
        ))}
      </div>
    </section>
  );
}
