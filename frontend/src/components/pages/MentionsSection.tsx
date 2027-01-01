import { lazy, Suspense, useMemo } from "react";
import { Link } from "react-router-dom";
import { NotebookText } from "lucide-react";
import { useTranslation } from "react-i18next";
import { twMerge } from "tailwind-merge";

import type { Page } from "@/api/schemas";
import { eyebrow, Section } from "@/components/common/Section";
import { linksIn, type PageLink } from "@/lib/pageLinks";
import { mentionsOf, plainText, type Mention } from "@/lib/pageText";
import { usePages } from "./usePages";
import { useRecords, type PageRecords } from "./useRecords";

const PageMarkdownLine = lazy(() => import("./PageMarkdown").then((m) => ({ default: m.PageMarkdownLine })));

/** Lines shown per page: past a few, the page itself is the place to read. */
const LINES = 5;

/**
 * Where the documentation talks about a record (#639): the pages that link it,
 * with the lines that do. Read off the pages, never stored, so it is right
 * after any edit. Nothing at all when no page does.
 *
 * `plain` is the shape of a split view's pane: an eyebrow and rows, no box.
 */
export function MentionsSection({ link, plain, className }: { link: PageLink; plain?: boolean; className?: string }) {
  const { t } = useTranslation(["pages", "common"]);
  const pages = usePages().data;
  const { kind, id } = link;
  const hits = useMemo(
    () => (pages ?? []).filter((p) => kind !== "page" || p.id !== id).flatMap((page) => {
      const lines = mentionsOf(page.body, { kind, id });
      return lines.length ? [{ page, lines }] : [];
    }),
    [pages, kind, id],
  );
  if (!hits.length) return null;

  const title = kind === "page" ? t("mentions.linkedFrom") : t("common:entities.documentation");
  const count = t("mentions.pages", { count: hits.length });
  // Wrapped, so the first page is :first-child and drops its rule.
  const body = (
    <div>
      <MentionRows hits={hits} />
    </div>
  );
  return plain ? (
    <section className={className}>
      <div className="mb-2 flex items-center gap-2">
        <h3 className={eyebrow}>{title}</h3>
        <span className="ml-auto text-xs text-default-400">{count}</span>
      </div>
      {body}
    </section>
  ) : (
    <Section title={title} right={count} className={twMerge("mb-[18px]", className)}>
      {body}
    </Section>
  );
}

/** Mounted only when a page links the record: what the lines link to is read. */
function MentionRows({ hits }: { hits: { page: Page; lines: Mention[] }[] }) {
  const records = useRecords(useMemo(() => hits.flatMap(({ lines }) => lines.slice(0, LINES).flatMap((l) => linksIn(l.text))), [hits]));
  return hits.map(({ page, lines }) => <PageMentions key={page.id} page={page} lines={lines} records={records} />);
}

function PageMentions({ page, lines, records }: { page: Page; lines: Mention[]; records: PageRecords }) {
  const { t } = useTranslation("pages");
  return (
    <div className="border-t border-foreground/[0.06] py-3 first:border-t-0 first:pt-0 last:pb-0">
      <Link to={`/pages/${page.id}`} className="inline-flex max-w-full items-center gap-2 text-[13px] font-medium text-link hover:underline">
        <NotebookText size={13} className="shrink-0" aria-hidden />
        <span className="truncate">{page.title}</span>
      </Link>
      {lines.slice(0, LINES).map((l, i) => (
        <div key={i} className="mt-1.5 pl-[21px] text-[13px] leading-[1.9] text-default-500 [overflow-wrap:anywhere]">
          {l.section?.text && (
            <Link to={{ pathname: `/pages/${page.id}`, hash: `#${l.section.id}` }} className="mr-2 text-default-400 hover:text-foreground">
              {l.section.text} ›
            </Link>
          )}
          <Suspense fallback={plainText(l.text)}>
            <PageMarkdownLine text={l.text} records={records} />
          </Suspense>
        </div>
      ))}
      {lines.length > LINES && <p className="mt-1.5 pl-[21px] text-xs text-default-400">{t("mentions.more", { count: lines.length - LINES })}</p>}
    </div>
  );
}
