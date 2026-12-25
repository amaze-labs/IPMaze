import { NotebookText } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { Page } from "@/api/schemas";
import { BackLink } from "@/components/common/BackLink";
import { EmptyState } from "@/components/common/EmptyState";
import { NotFound } from "@/components/common/NotFound";
import { Timestamps } from "@/components/common/Timestamps";
import PageMarkdown from "./PageMarkdown";
import type { PageRecords } from "./useRecords";

/** The selected page, to read. */
export function PageDetailPane({ page, notFound, records, onBack }: { page: Page | undefined; notFound: boolean; records: PageRecords; onBack: () => void }) {
  const { t } = useTranslation(["pages", "common"]);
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
      </header>
      <div className="flex-1 px-4 pb-10 pt-6 sm:px-8">
        <div className="max-w-[860px]">
          {page.body.trim() ? <PageMarkdown body={page.body} records={records} /> : <p className="text-sm text-default-400">{t("detail.empty")}</p>}
        </div>
      </div>
      <Timestamps id={page.id} created={page.created_at} updated={page.updated_at} className="px-4 pb-8 sm:px-8">
        {page.updated_by && <span>{t("detail.savedBy", { user: page.updated_by })}</span>}
      </Timestamps>
    </div>
  );
}
