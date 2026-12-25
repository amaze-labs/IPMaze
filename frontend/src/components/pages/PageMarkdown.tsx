import { useEffect, useMemo, type ComponentProps, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { Check } from "lucide-react";
import Markdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { Chip, type ChipTone } from "@/components/common/Chip";
import { tableHead } from "@/components/common/Section";
import { cn } from "@/lib/utils";
import { parsePageLink } from "@/lib/pageLinks";
import { headings } from "@/lib/pageText";
import { RecordChip } from "./RecordChip";
import type { PageRecords } from "./useRecords";

/** Its own chunk: the parser is loaded by whoever has a page to draw. */

type HastNode = { type: string; value?: string; children?: HastNode[] };
const textOf = (node: HastNode | undefined): string => node?.value ?? node?.children?.map(textOf).join("") ?? "";

/** What a firewall table is made of: a cell that is only a verdict is a chip,
 *  one that is only ports is mono. */
const VERDICT: Record<string, ChipTone> = {
  accept: "success", allow: "success", permit: "success",
  block: "danger", deny: "danger", drop: "danger", reject: "danger",
};
const PORTS = /^[\d ,:-]{1,80}\/ ?(tcp|udp|sctp|tcp\+udp)$/i;

const external = "text-link underline-offset-2 hover:underline";

const HEADING = [
  "mb-3 mt-9 text-lg font-semibold tracking-tight",
  "mb-3 mt-8 text-lg font-semibold tracking-tight",
  "mb-2 mt-6 text-[15px] font-semibold",
  "mb-2 mt-5 text-[14.5px] font-medium",
];

function components(records: PageRecords, ids: Map<number, string> | null): Components {
  const text = "text-[14.5px] leading-[1.75] text-default-600";
  const heading = (level: number) =>
    function Heading({ node, children }: { node?: { position?: { start: { line: number } } }; children?: ReactNode }) {
      // The page's title is the h2, so a `#` starts at h3.
      const Tag = `h${Math.min(level + 2, 6)}` as "h3";
      const id = ids?.get(node?.position?.start.line ?? -1);
      return (
        <Tag id={id} className={cn("scroll-mt-20 text-foreground first:mt-0 md:scroll-mt-6", HEADING[Math.min(level, 4) - 1])}>
          {children}
        </Tag>
      );
    };
  const link = ({ node, href, children }: ComponentProps<"a"> & { node?: unknown }) => {
    const record = parsePageLink(href);
    if (record) return <RecordChip link={record} written={textOf(node as HastNode)} records={records} />;
    if (!href) return <>{children}</>;
    // A heading of this page (`[…](#between-networks)`), or a footnote.
    if (href.startsWith("#")) {
      return (
        <Link to={{ hash: href.startsWith("#user-content-") ? href : `#h-${href.slice(1)}` }} className={external}>
          {children}
        </Link>
      );
    }
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={external}>
        {children}
      </a>
    );
  };
  return {
    a: link,
    // Never loaded: the CSP refuses another site's images, and asking for one
    // would tell that site who reads the page.
    img: ({ node, src, alt }) => link({ node: { type: "text", value: alt } as HastNode, href: typeof src === "string" ? src : undefined, children: alt || src }),
    h1: heading(1),
    h2: heading(2),
    h3: heading(3),
    h4: heading(4),
    h5: heading(5),
    h6: heading(6),
    p: ({ children }) => (ids ? <p className={cn("my-3 first:mt-0", text)}>{children}</p> : <>{children}</>),
    ul: ({ children, className }) => (
      <ul className={cn("my-3 space-y-1.5 marker:text-default-400", text, className?.includes("contains-task-list") ? "list-none" : "list-disc pl-5")}>{children}</ul>
    ),
    ol: ({ children, start }) => (
      <ol start={start} className={cn("my-3 list-decimal space-y-1.5 pl-6 marker:text-default-400", text)}>
        {children}
      </ol>
    ),
    // A task's box: it is ticked in the text, by editing the page.
    input: ({ checked }) => (
      <span
        role="img"
        aria-label={checked ? "[x]" : "[ ]"}
        className={cn(
          "mr-2 inline-flex size-4 items-center justify-center rounded border align-[-3px]",
          checked ? "border-primary bg-primary text-primary-foreground" : "border-foreground/25",
        )}
      >
        {checked && <Check size={11} strokeWidth={3} aria-hidden />}
      </span>
    ),
    strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
    blockquote: ({ children }) => <blockquote className="my-4 border-l-2 border-foreground/[0.12] pl-4">{children}</blockquote>,
    hr: () => <hr className="my-6 border-foreground/[0.08]" />,
    code: ({ children, className }) => (
      <code className={cn("rounded-md bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[0.88em] text-foreground [overflow-wrap:anywhere]", className)}>{children}</code>
    ),
    pre: ({ children }) => (
      <pre className="my-4 overflow-x-auto rounded-2xl border border-foreground/[0.08] bg-content1 p-4 text-[13px] leading-relaxed [&_code]:bg-transparent [&_code]:p-0 [&_code]:[overflow-wrap:normal]">
        {children}
      </pre>
    ),
    table: ({ children }) => (
      <div className="my-4 overflow-x-auto rounded-2xl border border-foreground/[0.08] bg-content1">
        <table className="w-full border-collapse text-[13px]">{children}</table>
      </div>
    ),
    th: ({ children, style }) => (
      <th style={style} className={cn("whitespace-nowrap border-b border-foreground/[0.06] px-3.5 py-2.5 text-left", tableHead)}>
        {children}
      </th>
    ),
    td: ({ children, style }) => {
      const only = typeof children === "string" ? children.trim() : "";
      const verdict = VERDICT[only.toLowerCase()];
      return (
        <td style={style} className="border-b border-foreground/[0.05] px-3.5 py-2.5 align-middle text-default-600 [tr:last-child_&]:border-b-0">
          {verdict ? (
            <Chip tone={verdict}>{only}</Chip>
          ) : PORTS.test(only) ? (
            <span className="whitespace-nowrap font-mono text-[12px]">{only}</span>
          ) : (
            children
          )}
        </td>
      );
    },
  };
}

/** The library drops an address whose scheme it doesn't know (`javascript:`
 *  and the rest); ours is let through. */
const urlTransform = (url: string) => (parsePageLink(url) ? url : defaultUrlTransform(url));
const PLUGINS = [remarkGfm];

/** A page's text. HTML in it is shown as it is written, never interpreted. */
export default function PageMarkdown({ body, records }: { body: string; records: PageRecords }) {
  const drawn = useMemo(() => components(records, new Map(headings(body).map((h) => [h.line, h.id]))), [body, records]);

  // The text is drawn after the page has loaded, so the browser had nothing
  // to scroll to yet: `/pages/<id>#h-…`, from the outline or from a record.
  const { hash, key } = useLocation();
  useEffect(() => {
    if (!hash) return;
    try {
      document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView();
    } catch {
      /* not an anchor: a `%` typed by hand in the address */
    }
  }, [hash, key]);

  return (
    <div className="[overflow-wrap:anywhere]">
      <Markdown remarkPlugins={PLUGINS} urlTransform={urlTransform} components={drawn}>
        {body}
      </Markdown>
    </div>
  );
}

/** One line of a page, drawn inside another one's list. */
export function PageMarkdownLine({ text, records }: { text: string; records: PageRecords }) {
  const drawn = useMemo(() => components(records, null), [records]);
  return (
    <Markdown remarkPlugins={PLUGINS} urlTransform={urlTransform} components={drawn}>
      {text}
    </Markdown>
  );
}
