import { NotebookText, Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { Page } from "@/api/schemas";
import { BackLink } from "@/components/common/BackLink";
import { EmptyState } from "@/components/common/EmptyState";
import { NotFound } from "@/components/common/NotFound";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Timestamps } from "@/components/common/Timestamps";
import { Button } from "@/components/ui/Button";
import { useHasPageDraft } from "@/lib/pageDrafts";
import { MentionsSection } from "./MentionsSection";
import PageMarkdown from "./PageMarkdown";
import type { PageRecords } from "./useRecords";

/** The selected page, to read. */
export function PageDetailPane({
  page,
  notFound,
  records,
  scope,
  canWrite,
  onEdit,
  onDelete,
  onDiscard,
  onBack,
}: {
  page: Page | undefined;
  notFound: boolean;
  records: PageRecords;
  scope: string | null;
  canWrite: boolean;
  onEdit: () => void;
  onDelete: () => void;
  /** Drop the changes left unsaved in the editor. */
  onDiscard: () => void;
  onBack: () => void;
}) {
  const { t } = useTranslation(["pages", "common"]);
  const unsaved = useHasPageDraft(scope, page?.id ?? "");
  if (!page) {
    return notFound ? (
      <NotFound icon={<NotebookText size={22} aria-hidden />} what={t("detail.notFound")} back={{ onClick: onBack, label: t("common:entities.documentation") }} />
    ) : (
      <EmptyState icon={<NotebookText size={22} aria-hidden />} title={t("detail.selectTitle")} description={t("detail.selectDescription")} />
    );
  }
  return (
    // Keyed by the page: another one starts from its top.
    <div key={page.id} className="flex min-h-0 flex-1 flex-col md:overflow-y-auto">
      <header className="flex flex-wrap items-center gap-3 border-b border-foreground/[0.06] px-4 pb-4 pt-5 sm:px-8">
        <BackLink onClick={onBack} label={t("common:entities.documentation")} className="w-full md:hidden" />
        <h2 className="min-w-0 flex-1 text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]">{page.title}</h2>
        <div className="flex gap-2">
          <ReadOnlyTooltip show={!canWrite}>
            <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!canWrite} onPress={onEdit}>
              {t("common:actions.edit")}
            </Button>
          </ReadOnlyTooltip>
          <ReadOnlyTooltip show={!canWrite}>
            <Button variant="danger-soft" size="sm" startContent={<Trash2 size={13} />} isDisabled={!canWrite} onPress={onDelete}>
              {t("common:actions.delete")}
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>
      {unsaved && canWrite && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-warning/25 bg-warning/[0.08] px-4 py-2.5 text-[13px] sm:px-8">
          <p className="min-w-0 flex-1 basis-60">{t("draft.notice")}</p>
          <Button size="sm" variant="outline" onPress={onEdit}>
            {t("draft.resume")}
          </Button>
          <Button size="sm" variant="danger-soft" onPress={onDiscard}>
            {t("draft.discard")}
          </Button>
        </div>
      )}
      <div className="flex-1 px-4 pb-10 pt-6 sm:px-8">
        <div className="max-w-[860px]">
          {page.body.trim() ? <PageMarkdown body={page.body} records={records} /> : <p className="text-sm text-default-400">{t("detail.empty")}</p>}
        </div>
      </div>
      <MentionsSection plain link={{ kind: "page", id: page.id }} className="mx-4 mb-6 max-w-[860px] border-t border-foreground/[0.06] pt-5 sm:mx-8" />
      <Timestamps id={page.id} created={page.created_at} updated={page.updated_at} className="px-4 pb-8 sm:px-8">
        {page.updated_by && <span>{t("detail.savedBy", { user: page.updated_by })}</span>}
      </Timestamps>
    </div>
  );
}
