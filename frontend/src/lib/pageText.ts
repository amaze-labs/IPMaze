/**
 * What is read off a page's Markdown without drawing it (#639): its headings,
 * and the lines that mention a record. Never stored, so never out of date.
 */
import { LINK_IN_TEXT, unescapeName, type PageLink } from "./pageLinks.ts";

export interface Heading {
  /** 1-based, as the Markdown parser counts: the drawn heading finds its id by it. */
  line: number;
  level: number;
  text: string;
  /** The anchor. Prefixed: a heading "Root" must not take the app's `#root`. */
  id: string;
}

/** The lines outside code blocks: in one nothing is a heading nor a link. */
function* textLines(body: string): Generator<{ line: number; text: string }> {
  let fence: string | null = null;
  let line = 0;
  for (const text of body.split("\n")) {
    line++;
    const mark = text.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
      continue;
    }
    if (mark && !(mark[1][0] === "`" && mark[2].includes("`"))) {
      fence = mark[1];
      continue;
    }
    yield { line, text };
  }
}

/** A line of Markdown as it reads. The pages are somebody else's text, up to
 *  100,000 characters on one line: no pattern here may look ahead without a
 *  bound. */
export function plainText(md: string): string {
  return unescapeName(
    md
      .replace(LINK_IN_TEXT, "$1")
      .replace(/!?\[([^[\]]*)\]\([^()]*\)/g, "$1")
      .replace(/(\*\*|__|~~|`)(.{1,500}?)\1/g, "$2")
      .replace(/(^|\W)([*_])(\S(?:.{0,500}?\S)?)\2(?=\W|$)/g, "$1$3"),
  ).trim();
}

/** "Between networks" → "between-networks", as GitHub does. */
export const slug = (text: string) =>
  text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");

/** "Root ##" is the heading "Root". */
function withoutClosing(text: string): string {
  let end = text.length;
  while (text[end - 1] === "#") end--;
  return end === 0 || /\s/.test(text[end - 1]) ? text.slice(0, end) : text;
}

export function headings(body: string): Heading[] {
  const seen = new Map<string, number>();
  const out: Heading[] = [];
  for (const { line, text } of textLines(body)) {
    const m = text.match(/^ {0,3}(#{1,6})(?=[ \t]|$)/);
    if (!m) continue;
    const name = plainText(withoutClosing(text.slice(m[0].length).trim()));
    const base = slug(name);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.push({ line, level: m[1].length, text: name, id: `h-${base}${n ? `-${n}` : ""}` });
  }
  return out;
}

export interface Mention {
  /** The heading it is under, null before the first one. */
  section: Heading | null;
  /** The line, still Markdown, without its bullet; a table row's cells joined. */
  text: string;
}

/** The lines of a page that link this record. Empty for one that doesn't. */
export function mentionsOf(body: string, link: PageLink): Mention[] {
  const target = new RegExp(`\\bipmaze:${link.kind}/${link.id}(?![\\w-])`);
  if (!target.test(body)) return [];
  const heads = headings(body);
  let next = 0;
  let section: Heading | null = null;
  const out: Mention[] = [];
  for (const { line, text } of textLines(body)) {
    while (next < heads.length && heads[next].line <= line) section = heads[next++];
    if (!target.test(text)) continue;
    const definition = /^ {0,3}\[[^\]]+\]:/.test(text);
    const row = /^\s*\|/.test(text);
    out.push({
      section,
      text: definition
        ? ""
        : row
          ? text.split(/(?<!\\)\|/).map((c) => c.trim()).filter(Boolean).join(" · ")
          : text.replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?/, ""),
    });
  }
  return out;
}

const read = new WeakMap<object, { plain: string; lower: string }[]>();

/** The first line of a page that has `needle` (lowercase), as it reads. The
 *  search asks at every key: a page is read once. */
export function lineWith(page: { body: string }, needle: string): string | null {
  let lines = read.get(page);
  if (!lines) {
    lines = page.body.split("\n").map((text) => {
      const plain = plainText(text.replace(/^\s*(?:#{1,6}|[-*+]|\d{1,9}[.)])\s+/, ""))
        .replace(/\s+/g, " ")
        .replace(/ ?\| ?/g, " · ")
        .replace(/^ ?· | · ?$/g, "");
      return { plain, lower: plain.toLowerCase() };
    });
    read.set(page, lines);
  }
  return lines.find((l) => l.lower.includes(needle))?.plain ?? null;
}
