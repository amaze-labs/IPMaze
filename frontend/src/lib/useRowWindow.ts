import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import type { FocusEvent, RefObject } from "react";
import {
  defaultRangeExtractor,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  observeWindowOffset,
  observeWindowRect,
  useVirtualizer,
  type Range,
  type Virtualizer,
} from "@tanstack/react-virtual";

/** A list up to this long is drawn whole, as if this file did not exist: the
 *  browser's own find (Ctrl+F), printing and "select all" see every row.
 *  Above it only the rows around the screen are drawn (#615). */
export const WINDOW_ABOVE = 200;
/** Rows drawn beyond each edge of the screen. */
const OVERSCAN = 12;

/** One row to draw. `gap` is the height of the rows left out just before it. */
export interface WindowRow {
  index: number;
  gap: number;
}

export interface RowWindow {
  rows: WindowRow[];
  /** Height of the rows left out after the last drawn one. */
  after: number;
  /** False: every row is drawn and there are no gaps. */
  windowed: boolean;
  /** Goes on every row, with `data-index={index}`: its real height replaces
   *  the estimate. Undefined while the list is drawn whole. */
  rowRef: ((el: Element | null) => void) | undefined;
  /** Goes on the element around the rows: the row that has the focus stays
   *  drawn wherever the list is scrolled. */
  onFocus: (e: FocusEvent<HTMLElement>) => void;
}

/** Below Tailwind's `md`, for a row's estimated height. */
export const isPhone = () => window.matchMedia("(max-width: 767px)").matches;

type Scroller = HTMLElement | Window;

const isWindow = (s: Scroller): s is Window => s === window;

/** What scrolls the list: the pane around it from `md` up in the split
 *  pages, the window everywhere else. An ancestor only counts when it really
 *  overflows: `overflow-x: auto` alone computes to `overflow-y: auto` too. */
function scrollerOf(list: HTMLElement): Scroller {
  for (let el = list.parentElement; el && el !== document.body; el = el.parentElement) {
    if (el.scrollHeight <= el.clientHeight + 1) continue;
    const { overflowY } = getComputedStyle(el);
    if (overflowY === "auto" || overflowY === "scroll") return el;
  }
  return window;
}

const scrollTopOf = (s: Scroller) => (isWindow(s) ? s.scrollY : s.scrollTop);

// The library has one hook for an element and one for the window; which of
// the two scrolls changes here with the width of the screen.
type AnyVirtualizer = Virtualizer<Element, Element>;
const observeRect: typeof observeElementRect = (v, cb) =>
  isWindow(v.scrollElement as unknown as Scroller)
    ? observeWindowRect(v as unknown as Virtualizer<Window, Element>, cb)
    : observeElementRect(v, cb);
const observeOffset: typeof observeElementOffset = (v, cb) =>
  isWindow(v.scrollElement as unknown as Scroller)
    ? observeWindowOffset(v as unknown as Virtualizer<Window, Element>, cb)
    : observeElementOffset(v, cb);

/**
 * Draws a long list a screenful at a time (#615). The rows stay in the normal
 * flow, in order, with a gap in place of the ones left out — so the same
 * markup works in a `<table>`, a `<ul>` and the hosts tree, and a list short
 * enough to be drawn whole is untouched.
 *
 * `listRef` is the element whose top is the first row's. It needs
 * `[overflow-anchor:none]`: heights are corrected here, and the browser
 * correcting them as well would move the page twice.
 */
export function useRowWindow({
  keys,
  estimate,
  listRef,
  keepKey = null,
  above = WINDOW_ABOVE,
}: {
  /** Every row's key, in display order. Keep it stable between renders. */
  keys: readonly string[];
  /** A row's height before it is measured. */
  estimate: (index: number) => number;
  listRef: RefObject<HTMLElement | null>;
  /** A row that must stay drawn (the tree's tab stop). */
  keepKey?: string | null;
  /** Another limit, for a short list on a page of many, or heavy rows. */
  above?: number;
}): RowWindow {
  const windowed = keys.length > above;

  const [scroller, setScroller] = useState<Scroller | null>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!windowed || !list) return;
    const find = () => setScroller(scrollerOf(list));
    find();
    // Asked again when a box around the list changes size: crossing `md`
    // changes what scrolls, and a full-bleed page gets its fixed height only
    // after its first render (`useFullBleedLayout`).
    const ro = new ResizeObserver(find);
    for (let el = list.parentElement; el; el = el.parentElement) ro.observe(el);
    return () => ro.disconnect();
  }, [windowed, listRef]);

  // Where the list starts inside what scrolls. What is above it changes
  // height on its own (the address map loading), so it is read again after
  // every render, and a scroll always ends in one.
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!windowed || !scroller || !list) return;
    const top = isWindow(scroller) ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop;
    const next = Math.round(list.getBoundingClientRect().top - top + scrollTopOf(scroller));
    if (next !== margin) setMargin(next);
  });

  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const onFocus = useCallback(
    (e: FocusEvent<HTMLElement>) => {
      // A dialog opened from a row is drawn elsewhere, but its events still
      // come through here: no row around the target, nothing to change.
      const at = (e.target as HTMLElement).closest("[data-index]")?.getAttribute("data-index");
      const key = at == null ? undefined : keys[Number(at)];
      if (key !== undefined) setFocusedKey(key);
    },
    [keys]
  );

  // The kept rows bring their neighbours, so Tab and the arrows go on from
  // where the focus is even when that is off screen.
  const kept = useMemo(() => {
    const out = new Set<number>();
    if (!windowed) return out;
    for (const key of [keepKey, focusedKey]) {
      const i = key === null ? -1 : keys.indexOf(key);
      if (i < 0) continue;
      for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < keys.length) out.add(j);
    }
    return out;
  }, [windowed, keys, keepKey, focusedKey]);
  const rangeExtractor = useCallback(
    (range: Range) => [...new Set([...defaultRangeExtractor(range), ...kept])].sort((a, b) => a - b),
    [kept]
  );
  const getItemKey = useCallback((i: number) => keys[i] ?? i, [keys]);

  const virtualizer: AnyVirtualizer = useVirtualizer<Element, Element>({
    count: keys.length,
    enabled: windowed && scroller !== null,
    getScrollElement: () => scroller as unknown as Element | null,
    // Asked when the scroller is attached, and written back to it.
    initialOffset: () => (scroller ? scrollTopOf(scroller) : 0),
    observeElementRect: observeRect,
    observeElementOffset: observeOffset,
    scrollToFn: elementScroll,
    estimateSize: estimate,
    getItemKey,
    rangeExtractor,
    scrollMargin: margin,
    overscan: OVERSCAN,
  });

  if (!windowed) {
    return { rows: keys.map((_, index) => ({ index, gap: 0 })), after: 0, windowed, rowRef: undefined, onFocus };
  }
  const rows: WindowRow[] = [];
  let end = margin;
  for (const item of virtualizer.getVirtualItems()) {
    rows.push({ index: item.index, gap: Math.max(0, item.start - end) });
    end = item.end;
  }
  // Not attached yet (the first pass, before the browser paints): the whole
  // height, so what scrolls can be told and a restored position fits.
  const total = scroller ? virtualizer.getTotalSize() : keys.reduce((sum, _, i) => sum + estimate(i), 0);
  return { rows, after: Math.max(0, total - (end - margin)), windowed, rowRef: virtualizer.measureElement, onFocus };
}
