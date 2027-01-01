import { useEffect, useMemo, useState } from "react";
import { Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { NotebookText, RefreshCw, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { deletePage, PAGES_KEY } from "@/api/endpoints/pages";
import { useSiteAccess } from "@/auth/siteAccess";
import { useTenant } from "@/auth/TenantContext";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { SplitListShell, splitDetailSide, splitListSide } from "@/components/common/SplitList";
import { useFullBleedLayout } from "@/components/layout/PageLayoutContext";
import { PageDetailPane } from "@/components/pages/PageDetailPane";
import { PageEditPane } from "@/components/pages/PageEditPane";
import { PageListPane } from "@/components/pages/PageListPane";
import { usePages } from "@/components/pages/usePages";
import { useRecords } from "@/components/pages/useRecords";
import { getPageDraft, NEW_PAGE, setPageDraft } from "@/lib/pageDrafts";
import { linksIn } from "@/lib/pageLinks";
import { usePageTitle } from "@/lib/pageTitle";

/**
 * The documentation (#639): the pages on the left, the selected one on the
 * right. The selection IS the route, `/pages/:pageId` — not `/documentation`,
 * where an installation may already serve files of its own. `?edit` opens the
 * editor in its place, `/pages/new` on an empty page.
 */
export function DocumentationPage() {
  const { t } = useTranslation(["pages", "common"]);
  useFullBleedLayout();
  const { pageId = null } = useParams<{ pageId: string }>();
  const editAsked = useSearchParams()[0].has("edit");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { activeTenantId: scope } = useTenant();
  const { canWriteAll: canWrite, limited } = useSiteAccess();
  const pagesQ = usePages();
  const page = pagesQ.data?.find((p) => p.id === pageId);
  const records = useRecords(useMemo(() => linksIn(page?.body ?? ""), [page?.body]));
  const isNew = pageId === NEW_PAGE;
  // A page deleted while it is being written stays open: the text is there.
  const isEditing = canWrite && !!pageId && (isNew || (editAsked && (!!page || !!getPageDraft(scope, pageId))));
  usePageTitle(isNew ? t("editor.newPage") : page?.title, t("common:entities.documentation"));

  const [deleteOpen, setDeleteOpen] = useState(false);
  useEffect(() => setDeleteOpen(false), [pageId]);
  const remove = useMutation({
    mutationFn: deletePage,
    onSuccess: (_, id) => {
      setPageDraft(scope, id, null);
      void queryClient.invalidateQueries({ queryKey: PAGES_KEY });
      setDeleteOpen(false);
      navigate("/pages");
    },
  });

  // An access kept to some sites has no pages (#742): an old link, a change of workspace.
  if (limited) return <Navigate to="/" replace />;
  if (!pagesQ.data) {
    return (
      <div className="flex min-h-0 w-full flex-1">
        <div className={splitListSide(false)}>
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
    // lg+: both panes; below, one at a time. From md the shell's full-bleed
    // column is the viewport and a pane scrolls on its own, on a phone the page does.
    <div className="flex min-h-0 w-full flex-1">
      <div className={splitListSide(!!pageId)}>
        <PageListPane pages={pagesQ.data} selectedId={pageId} scope={scope} canWrite={canWrite} onCreate={() => navigate(`/pages/${NEW_PAGE}`)} />
      </div>
      <div className={splitDetailSide(!!pageId)}>
        {isEditing ? (
          <PageEditPane
            key={`${scope}/${pageId}`}
            pageId={pageId}
            page={page}
            scope={scope}
            onClose={(id) => navigate(id ? `/pages/${id}` : "/pages", { replace: true })}
          />
        ) : (
          <PageDetailPane
            page={page}
            notFound={!!pageId}
            records={records}
            scope={scope}
            canWrite={canWrite}
            onEdit={() => navigate({ search: "?edit" })}
            onDelete={() => setDeleteOpen(true)}
            onDiscard={() => pageId && setPageDraft(scope, pageId, null)}
            onBack={() => navigate("/pages")}
          />
        )}
      </div>
      <ConfirmDialog
        isOpen={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => page && remove.mutate(page.id)}
        title={t("detail.deleteTitle", { title: page?.title ?? "" })}
        description={t("detail.deleteDescription")}
        confirmLabel={t("common:actions.delete")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={remove.isPending}
      />
    </div>
  );
}
