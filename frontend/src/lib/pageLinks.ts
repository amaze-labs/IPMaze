/**
 * The links to records in a documentation page (#639): a Markdown link of a
 * scheme of our own, `[nas-01](ipmaze:host/<id>)`. The id says which record;
 * the text is what its name was, read only once the record is gone.
 */

/** What a link can point at: `PAGE_LINK_KINDS` in `backend/page_links.py`. */
export const PAGE_LINK_KINDS = ["site", "network", "host", "appliance", "vip", "cluster", "wifi", "page", "in-line-device"] as const;
export type PageLinkKind = (typeof PAGE_LINK_KINDS)[number];

export interface PageLink {
  kind: PageLinkKind;
  /** The record's id, or `deleted` in a page restored without its record. */
  id: string;
}

const KINDS = PAGE_LINK_KINDS.join("|");
const HREF = new RegExp(`^ipmaze:(${KINDS})/([\\w-]*)$`);
/** A whole link in the text: 1 its name as written, 2 the kind, 3 the id. A
 *  bracket in a name is escaped, so a text full of `[` is read once. */
export const LINK_IN_TEXT = new RegExp(`\\[((?:\\\\.|[^[\\]\\\\\\n])*)\\]\\(ipmaze:(${KINDS})/([\\w-]*)\\)`, "g");

export function parsePageLink(href: string | undefined): PageLink | null {
  const m = href?.match(HREF);
  return m ? { kind: m[1] as PageLinkKind, id: m[2] } : null;
}

/** Where a record's page is: every kind has one, `/<kind>s/<id>`. */
export const recordPath = (l: PageLink) => `/${l.kind}s/${l.id}`;

/** A name may hold anything (an SSID does): nothing in it is Markdown, and a
 *  `|` doesn't end the table cell the link is in. */
const escapeName = (name: string) => name.replace(/\s+/g, " ").replace(/[\\`*_[\]<>|~&]/g, "\\$&");
export const unescapeName = (written: string) => written.replace(/\\([\\`*_[\]<>|~&])/g, "$1");

export const writePageLink = (l: PageLink, name: string) => `[${escapeName(name)}](ipmaze:${l.kind}/${l.id})`;

/** Every record a text links to. */
export const linksIn = (text: string): PageLink[] => [...text.matchAll(LINK_IN_TEXT)].map((m) => ({ kind: m[2] as PageLinkKind, id: m[3] }));
