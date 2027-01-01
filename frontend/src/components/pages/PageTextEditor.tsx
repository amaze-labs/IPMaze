import { useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { autocompletion, startCompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorSelection, EditorState, RangeSetBuilder, StateEffect } from "@codemirror/state";
import { Decoration, EditorView, keymap, placeholder, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { AtSign, Bold, Heading2, List, Table } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { LINK_IN_TEXT, PAGE_LINK_KINDS, unescapeName, writePageLink, type PageLink, type PageLinkKind } from "@/lib/pageLinks";
import { RecordChip } from "./RecordChip";
import type { PageRecord, PageRecords } from "./useRecords";

/** Its own chunk: CodeMirror is loaded by whoever writes, never by a reader. */

const KIND_LABEL: Record<PageLinkKind, () => string> = {
  site: () => i18n.t("common:entities.sites"),
  network: () => i18n.t("common:entities.networks"),
  host: () => i18n.t("common:entities.hosts"),
  appliance: () => i18n.t("common:entities.appliances"),
  vip: () => i18n.t("common:entities.vips"),
  cluster: () => i18n.t("common:entities.clusters"),
  wifi: () => i18n.t("common:entities.wifi"),
  page: () => i18n.t("common:entities.documentation"),
  "in-line-device": () => i18n.t("common:entities.in_line_devices"),
};
const PER_KIND = 8;

/** The records were read again: draw the chips with today's names. */
const recordsRead = StateEffect.define<null>();

/** A link, drawn as the chip the reader will see; the cursor steps over it
 *  and one Backspace takes it out whole. */
class LinkWidget extends WidgetType {
  private root: Root | null = null;
  constructor(readonly link: PageLink, readonly written: string, readonly records: PageRecords) {
    super();
  }
  eq(o: LinkWidget) {
    return o.link.kind === this.link.kind && o.link.id === this.link.id && o.written === this.written && o.records === this.records;
  }
  toDOM() {
    const el = document.createElement("span");
    this.root = createRoot(el);
    this.root.render(<RecordChip link={this.link} written={this.written} records={this.records} isLink={false} />);
    return el;
  }
  destroy() {
    // Not while React is drawing: the editor is torn down from an effect.
    const root = this.root;
    queueMicrotask(() => root?.unmount());
  }
}

function linkChips(records: () => PageRecords) {
  const build = (view: EditorView) => {
    const set = new RangeSetBuilder<Decoration>();
    for (const { from, to } of view.visibleRanges) {
      for (const m of view.state.sliceDoc(from, to).matchAll(LINK_IN_TEXT)) {
        const widget = new LinkWidget({ kind: m[2] as PageLinkKind, id: m[3] }, unescapeName(m[1]), records());
        set.add(from + m.index, from + m.index + m[0].length, Decoration.replace({ widget }));
      }
    }
    return set.finish();
  };
  return ViewPlugin.fromClass(
    class {
      chips: DecorationSet;
      constructor(view: EditorView) {
        this.chips = build(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(recordsRead)))) this.chips = build(u.view);
      }
    },
    {
      decorations: (p) => p.chips,
      provide: (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.chips ?? Decoration.none),
    },
  );
}

/** What `@…` offers: the records whose name or detail (an address) holds what
 *  follows it, by kind. The kind with the best match comes first, so `@nas`
 *  then Enter is the host nas-01, not the site whose description says NAS. */
function completeRecord(records: () => PageRecords, selfId: string) {
  return async (c: CompletionContext): Promise<CompletionResult | null> => {
    const typed = c.matchBefore(/@[^\s@[\]()|]*/);
    // Not in an email address.
    if (!typed || (typed.from > 0 && /\w/.test(c.state.sliceDoc(typed.from - 1, typed.from)))) return null;
    const q = typed.text.slice(1).toLowerCase();
    const missBy = (r: PageRecord) => {
      const at = r.name.toLowerCase().indexOf(q);
      return at === 0 ? 0 : at > 0 ? 1 : r.detail.toLowerCase().includes(q) ? 2 : 3;
    };
    const stop = new AbortController();
    c.addEventListener("abort", () => stop.abort(), { onDocChange: true });
    const found = await records().find(q, stop.signal);
    if (c.aborted) return null;
    const options = PAGE_LINK_KINDS.flatMap((kind, i) => {
      const hits = found
        .filter((r) => r.kind === kind && r.id !== selfId)
        .map((r) => ({ r, miss: missBy(r) }))
        .filter((h) => h.miss < 3)
        .sort((a, b) => a.miss - b.miss)
        .slice(0, PER_KIND);
      const section = { name: KIND_LABEL[kind](), rank: (hits[0]?.miss ?? 0) * PAGE_LINK_KINDS.length + i };
      return hits.map(({ r }) => ({
        label: r.name,
        detail: r.detail,
        section,
        apply: (view: EditorView, _: unknown, from: number, to: number) => {
          const insert = writePageLink(r, r.name);
          view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: "input.complete" });
        },
      }));
    });
    return options.length ? { from: typed.from, options, filter: false } : null;
  };
}

const highlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: "600", fontSize: "1.12em", color: "var(--foreground)" },
  { tag: tags.strong, fontWeight: "600", color: "var(--foreground)" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: [tags.link, tags.url], color: "var(--link-color)" },
  { tag: tags.processingInstruction, color: "var(--default-400)" },
]);

const theme = EditorView.theme({
  "&": { fontSize: "13.5px", color: "var(--default-600)", backgroundColor: "transparent" },
  "&.cm-focused": { outline: "none" },
  // Under 16px, iOS zooms the page on focus.
  "@media (max-width: 767px)": { "&": { fontSize: "16px" } },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.9" },
  ".cm-content": { caretColor: "var(--foreground)", padding: "14px 0 40px", minHeight: "50vh" },
  ".cm-line": { padding: "0 16px" },
  ".cm-placeholder": { color: "var(--default-400)" },
  ".cm-tooltip.cm-tooltip-autocomplete": {
    background: "var(--content1)",
    border: "1px solid var(--border)",
    borderRadius: "14px",
    padding: "6px",
    boxShadow: "0 12px 40px rgb(0 0 0 / .16)",
    overflow: "hidden",
    zIndex: "50",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: "var(--font-sans)", maxHeight: "min(330px, 45vh)", minWidth: "min(400px, 80vw)", maxWidth: "min(560px, 92vw)" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": {
    padding: "7px 10px",
    borderRadius: "9px",
    display: "flex",
    alignItems: "center",
    gap: "10px",
    fontSize: "13px",
    color: "var(--default-600)",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": { background: "color-mix(in srgb, var(--accent) 12%, transparent)", color: "var(--foreground)" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > completion-section": {
    display: "block",
    border: "0",
    padding: "8px 10px 4px",
    fontSize: "10px",
    letterSpacing: ".16em",
    textTransform: "uppercase",
    color: "var(--default-400)",
    opacity: "1",
  },
  ".cm-completionLabel": { fontFamily: "var(--font-mono)", fontSize: "12.5px", flexShrink: "0", maxWidth: "65%", overflow: "hidden", textOverflow: "ellipsis" },
  ".cm-completionDetail": { marginLeft: "auto", fontStyle: "normal", fontSize: "12px", color: "var(--default-400)", overflow: "hidden", textOverflow: "ellipsis" },
});

/** Put `mark` before each selected line, or take it off when all have it. */
function toggleLines(view: EditorView, mark: string) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const lines = [];
  for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++) lines.push(state.doc.line(n));
  const off = lines.every((l) => l.text.startsWith(mark));
  const changes = state.changes(lines.map((l) => (off ? { from: l.from, to: l.from + mark.length } : { from: l.from, insert: mark })));
  // After the mark, where the text goes on.
  view.dispatch({ changes, selection: state.selection.map(changes, 1), userEvent: "input" });
}

const TOOLS = [
  { key: "heading", icon: Heading2, run: (view: EditorView) => toggleLines(view, "## ") },
  {
    key: "bold",
    icon: Bold,
    run: (view: EditorView) =>
      view.dispatch(
        view.state.changeByRange((r) => ({
          changes: [{ from: r.from, insert: "**" }, { from: r.to, insert: "**" }],
          range: EditorSelection.range(r.anchor + 2, r.head + 2),
        })),
        { userEvent: "input" },
      ),
  },
  { key: "list", icon: List, run: (view: EditorView) => toggleLines(view, "- ") },
  {
    key: "table",
    icon: Table,
    run: (view: EditorView) => {
      // After an empty line: a table glued to a paragraph or a list is not one.
      const { doc, selection } = view.state;
      const line = doc.lineAt(selection.main.head);
      const above = line.number > 1 && doc.line(line.number - 1).text.trim();
      const before = line.text.trim() ? "\n\n" : above ? "\n" : "";
      view.dispatch({
        changes: { from: line.to, insert: `${before}|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n` },
        selection: { anchor: line.to + before.length + 2 },
        userEvent: "input",
      });
    },
  },
] as const;

/** A page's text, to write. The text is the editor's own: `initial` is read
 *  once, `onChange` says every change. */
export default function PageTextEditor({
  initial,
  selfId,
  records,
  onChange,
  onSave,
}: {
  initial: string;
  /** The page being written: it doesn't offer itself. */
  selfId: string;
  records: PageRecords;
  onChange: (text: string) => void;
  onSave: () => void;
}) {
  const { t } = useTranslation("pages");
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef({ records, onChange, onSave });
  latest.current = { records, onChange, onSave };

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: initial,
        extensions: [
          history(),
          keymap.of([{ key: "Mod-s", preventDefault: true, run: () => (latest.current.onSave(), true) }, ...defaultKeymap, ...historyKeymap]),
          markdown({ base: markdownLanguage, completeHTMLTags: false }),
          syntaxHighlighting(highlight),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": i18n.t("pages:editor.body"), spellcheck: "true", autocapitalize: "sentences" }),
          placeholder(i18n.t("pages:editor.bodyPlaceholder")),
          linkChips(() => latest.current.records),
          autocompletion({ override: [completeRecord(() => latest.current.records, selfId)], icons: false }),
          theme,
          EditorView.updateListener.of((u) => u.docChanged && latest.current.onChange(u.state.doc.toString())),
        ],
      }),
    });
    view.current = v;
    return () => v.destroy();
    // Once: the parent mounts another one (`key`) for another page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => view.current?.dispatch({ effects: recordsRead.of(null) }), [records]);

  const run = (tool: (view: EditorView) => void) => {
    if (!view.current) return;
    tool(view.current);
    view.current.focus();
  };
  const linkRecord = (v: EditorView) => {
    const at = v.state.selection.main;
    const glued = at.from > 0 && /\w/.test(v.state.sliceDoc(at.from - 1, at.from));
    v.dispatch(v.state.replaceSelection(glued ? " @" : "@"));
    v.focus();
    startCompletion(v);
  };

  return (
    <>
      <div
        role="toolbar"
        aria-label={t("editor.body")}
        className="flex shrink-0 items-center gap-1 border-b border-foreground/[0.06] px-3 py-1.5 text-default-500 sm:px-7"
      >
        {TOOLS.map(({ key, icon: Icon, run: tool }) => (
          <button
            key={key}
            type="button"
            title={t(`editor.${key}`)}
            aria-label={t(`editor.${key}`)}
            onClick={() => run(tool)}
            className="flex size-8 items-center justify-center rounded-lg transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60"
          >
            <Icon size={15} aria-hidden />
          </button>
        ))}
        <button
          type="button"
          onClick={() => run(linkRecord)}
          className="ml-1 flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60"
        >
          <AtSign size={14} aria-hidden /> {t("editor.linkRecord")}
        </button>
        <span className="ml-auto text-xs text-default-400 max-lg:hidden">
          <Trans t={t} i18nKey="editor.hint" components={{ key: <span className="font-mono text-foreground" /> }} />
        </span>
      </div>
      <div ref={host} className="min-h-0 flex-1 sm:px-4 md:overflow-y-auto" />
    </>
  );
}
