import { lazy, Suspense, useMemo, useState } from "react";
import { Spinner } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ApiError } from "@/api/client";
import { createPage, PAGES_KEY, updatePage } from "@/api/endpoints/pages";
import { PAGE_BODY_MAX, PAGE_TITLE_MAX, type Page } from "@/api/schemas";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { Button } from "@/components/ui/Button";
import { TextInput } from "@/components/ui/fields";
import { locale } from "@/i18n";
import { getPageDraft, NEW_PAGE, setPageDraft, type PageDraft } from "@/lib/pageDrafts";
import { linksIn } from "@/lib/pageLinks";
import { useRecords } from "./useRecords";

const PageTextEditor = lazy(() => import("./PageTextEditor"));

/** What a save answers when the page moved under it: the notice says it. */
const MOVED = new Set(["page_changed", "page_not_found"]);

/** A page being written: a new one, or `page`. Mounted once per page (`key`). */
export function PageEditPane({
  pageId,
  page,
  scope,
  onClose,
}: {
  /** Its id, or `NEW_PAGE`. */
  pageId: string;
  /** As it is saved now; undefined for a new one, or one deleted meanwhile. */
  page: Page | undefined;
  scope: string | null;
  /** Done, with the page to show. */
  onClose: (id: string | null) => void;
}) {
  const { t } = useTranslation(["pages", "common"]);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<PageDraft>(
    () => getPageDraft(scope, pageId) ?? { title: page?.title ?? "", body: page?.body ?? "", revision: page?.revision ?? null },
  );
  const [initial] = useState(draft.body);
  const records = useRecords(useMemo(() => linksIn(draft.body), [draft.body]));
  const [askDiscard, setAskDiscard] = useState(false);

  const isDirty = (d: PageDraft) => d.title !== (page?.title ?? "") || d.body !== (page?.body ?? "");
  const change = (part: Partial<PageDraft>) => {
    const next = { ...draft, ...part };
    setDraft(next);
    setPageDraft(scope, pageId, isDirty(next) ? next : null);
  };

  const save = useMutation({
    mutationFn: async (revision: number | null) => {
      const input = { title: draft.title, body: draft.body };
      try {
        return page && revision !== null ? await updatePage(page.id, { ...input, revision }) : await createPage(input);
      } catch (err) {
        if (err instanceof ApiError && err.code && MOVED.has(err.code)) return null;
        throw err;
      }
    },
    onSuccess: async (saved) => {
      if (!saved) {
        await queryClient.invalidateQueries({ queryKey: PAGES_KEY });
        return;
      }
      setPageDraft(scope, pageId, null);
      queryClient.setQueryData<Page[]>(PAGES_KEY, (all) =>
        [...(all ?? []).filter((p) => p.id !== saved.id), saved].sort((a, b) => a.title.localeCompare(b.title, locale(), { sensitivity: "base" })),
      );
      void queryClient.invalidateQueries({ queryKey: PAGES_KEY });
      onClose(saved.id);
    },
  });

  const n = draft.body.length;
  const canSave = isDirty(draft) && !!draft.title.trim() && n <= PAGE_BODY_MAX && !save.isPending;
  const back = () => onClose(page ? page.id : null);
  const deleted = !page && pageId !== NEW_PAGE;
  const changed = !!page && draft.revision !== page.revision;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-foreground/[0.06] px-4 py-4 sm:px-8">
        <TextInput
          aria-label={t("editor.title")}
          placeholder={t("editor.titlePlaceholder")}
          value={draft.title}
          onValueChange={(title) => change({ title })}
          maxLength={PAGE_TITLE_MAX}
          autoFocus={pageId === NEW_PAGE && !draft.title}
          className="min-w-0 flex-1 basis-60"
          inputClassName="font-semibold"
        />
        <div className="ml-auto flex gap-2">
          <Button variant="outline" onPress={() => (isDirty(draft) ? setAskDiscard(true) : back())}>
            {t("common:actions.cancel")}
          </Button>
          <Button variant="primary" isLoading={save.isPending} isDisabled={!canSave} onPress={() => save.mutate(draft.revision)}>
            {t("common:actions.save")}
          </Button>
        </div>
      </header>

      {(changed || deleted) && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-warning/25 bg-warning/[0.08] px-4 py-3 text-[13px] sm:px-8">
          <AlertTriangle size={15} className="shrink-0 text-warning" aria-hidden />
          <p className="min-w-0 flex-1 basis-60">
            {deleted ? t("editor.deleted") : page?.updated_by ? t("editor.changedBy", { user: page.updated_by }) : t("editor.changed")}
          </p>
          {changed && (
            <div className="flex items-center gap-4">
              <a href={`/pages/${page.id}`} target="_blank" rel="noopener" className="font-medium text-link hover:underline">
                {t("editor.seeSaved")}
              </a>
              <Button size="sm" variant="outline" isDisabled={!draft.title.trim() || n > PAGE_BODY_MAX} isLoading={save.isPending} onPress={() => save.mutate(page.revision)}>
                {t("editor.overwrite")}
              </Button>
            </div>
          )}
        </div>
      )}

      <Suspense
        fallback={
          <div className="flex flex-1 items-center justify-center py-24">
            <Spinner color="accent" size="lg" />
          </div>
        }
      >
        <PageTextEditor initial={initial} selfId={pageId} records={records} onChange={(body) => change({ body })} onSave={() => canSave && save.mutate(draft.revision)} />
      </Suspense>

      <footer className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-foreground/[0.06] px-4 py-2.5 text-xs text-default-400 sm:px-8">
        <span>{t("editor.noPasswords")}</span>
        {n > PAGE_BODY_MAX * 0.9 && (
          <span className={n > PAGE_BODY_MAX ? "ml-auto text-danger" : "ml-auto"}>
            {t("editor.length", { n: n.toLocaleString(locale()), max: PAGE_BODY_MAX.toLocaleString(locale()) })}
          </span>
        )}
      </footer>

      <ConfirmDialog
        isOpen={askDiscard}
        onClose={() => setAskDiscard(false)}
        onConfirm={() => {
          setPageDraft(scope, pageId, null);
          back();
        }}
        title={t("draft.discardTitle")}
        description={t("draft.discardDescription")}
        confirmLabel={t("draft.discard")}
        cancelLabel={t("draft.resume")}
        variant="danger"
      />
    </div>
  );
}
