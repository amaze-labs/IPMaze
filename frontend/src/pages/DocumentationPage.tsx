import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { NotebookText, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { listPages, PAGES_KEY } from "@/api/endpoints/pages";
import { EmptyState } from "@/components/common/EmptyState";
import { SplitListShell } from "@/components/common/SplitList";
import { useFullBleedLayout } from "@/components/layout/PageLayoutContext";
import { PageDetailPane } from "@/components/pages/PageDetailPane";
import { PageListPane } from "@/components/pages/PageListPane";
import { useRecords } from "@/components/pages/useRecords";
import { usePageTitle } from "@/lib/pageTitle";

/**
 * The documentation (#639): the pages on the left, the selected one on the
 * right. The selection IS the route, `/pages/:pageId` — not `/documentation`,
 * where an installation may already serve files of its own.
 */
export function DocumentationPage() {
  const { t } = useTranslation(["pages", "common"]);
  useFullBleedLayout();
  const { pageId = null } = useParams<{ pageId: string }>();
  const navigate = useNavigate();
  const pagesQ = useQuery({ queryKey: PAGES_KEY, queryFn: listPages });
  const records = useRecords();
  const page = pagesQ.data?.find((p) => p.id === pageId);
  usePageTitle(page?.title, t("common:entities.documentation"));

  if (!pagesQ.data) {
    return (
      <div className="flex min-h-0 w-full flex-1">
        <div className="flex w-full flex-col md:w-auto md:min-h-0">
          <SplitListShell title={t("common:entities.documentation")} label={t("list.label")}>
            {pagesQ.isError ? (
              <EmptyState
                icon={<NotebookText size={24} />}
                title={t("list.loadError")}
                description={pagesQ.error.message}
                action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: () => void pagesQ.refetch() }}
              />
            ) : undefined}
          </SplitListShell>
        </div>
      </div>
    );
  }

  return (
    // md+: the shell's full-bleed column is the viewport, so each pane
    // scrolls on its own. Phones: one pane at a time, on the page scroll.
    <div className="flex min-h-0 w-full flex-1">
      <div className={pageId ? "hidden md:flex md:min-h-0 md:flex-col" : "flex w-full flex-col md:w-auto md:min-h-0"}>
        <PageListPane pages={pagesQ.data} selectedId={pageId} />
      </div>
      <div className={pageId ? "flex min-w-0 flex-1 flex-col md:min-h-0" : "hidden md:flex md:min-h-0 md:min-w-0 md:flex-1 md:flex-col"}>
        <PageDetailPane page={page} notFound={!!pageId} records={records} onBack={() => navigate("/pages")} />
      </div>
    </div>
  );
}
