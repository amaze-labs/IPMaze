import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FocusEvent, KeyboardEvent, RefObject } from "react";

/** One VISIBLE treeitem, in display order. */
export interface TreeItemInfo {
  key: string;
  parentKey: string | null;
  hasChildren: boolean;
  open: boolean;
}

/** Attribute every treeitem carries so focus can be moved to it by key. */
export const TREE_KEY_ATTR = "data-tree-key";

/** Frames a row just drawn and focused is kept in view for. */
const SETTLE_FRAMES = 4;

/**
 * Roving tabindex + the WAI-ARIA tree keys, over the visible items in
 * display order. One item is tabbable (the last focused one, else the first
 * visible); the others are reachable only with the arrows:
 * ↑/↓ previous/next, Home/End first/last, → expand (or step into the first
 * child when already open), ← collapse (or step out to the parent), Enter
 * activates. Keys are acted on only when a treeitem itself has focus, so a
 * button or link inside a row, or the inline panel, keeps its own keys.
 *
 * When the last focused item stops being visible (an ancestor collapsed, a
 * filter dropped it), the tab stop falls back to its nearest VISIBLE
 * ancestor, not to the top of the tree — and focus follows it when it was
 * in the tree. `parents` is every node's parent in the whole tree, collapsed
 * branches included; it is remembered across renders, so a node a filter
 * removed still finds its way up.
 *
 * In a long tree only the rows around the screen are drawn (`useRowWindow`,
 * #615), plus the tab stop: a move to a row that is not makes it the tab
 * stop first, and focuses it once it is there.
 */
export function useTreeKeyboard({
  items,
  parents,
  containerRef,
  onToggle,
  onActivate,
}: {
  items: TreeItemInfo[];
  parents: ReadonlyMap<string, string | null>;
  containerRef: RefObject<HTMLElement | null>;
  onToggle: (key: string) => void;
  onActivate: (item: TreeItemInfo) => void;
}) {
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const index = useMemo(() => new Map(items.map((it, i) => [it.key, i])), [items]);

  // Keys are stable (`host:<id>`, `cluster:<site>:<cluster>`, …): merging
  // every tree seen keeps the path of a node that is gone now.
  const known = useRef(new Map<string, string | null>());
  const merged = useRef<ReadonlyMap<string, string | null> | null>(null);
  if (merged.current !== parents) {
    merged.current = parents;
    for (const [k, p] of parents) known.current.set(k, p);
  }

  const resolved = useMemo(() => {
    let k = focusKey;
    const seen = new Set<string>();
    while (k !== null && !index.has(k) && !seen.has(k)) {
      seen.add(k);
      k = known.current.get(k) ?? null;
    }
    return k !== null && index.has(k) ? k : null;
    // `known` is a ref merged above; `parents` stands for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey, index, parents]);
  const tabbableKey = resolved ?? items[0]?.key ?? null;

  /** Focuses a row and scrolls to it; false when it is not drawn. */
  const focusRow = useCallback(
    (key: string) => {
      const el = containerRef.current?.querySelector<HTMLElement>(`[${TREE_KEY_ATTR}="${CSS.escape(key)}"]`);
      if (!el) return false;
      // The treeitem holds its inline panel too: let the browser scroll to
      // the row, not to the top of a tall panel.
      el.focus({ preventScroll: true });
      el.querySelector("[data-row]")?.scrollIntoView({ block: "nearest" });
      return true;
    },
    [containerRef]
  );
  const waiting = useRef<string | null>(null);
  const focusItem = useCallback(
    (key: string) => {
      setFocusKey(key);
      waiting.current = focusRow(key) ? null : key;
    },
    [focusRow]
  );
  // The render that made it the tab stop drew it.
  useLayoutEffect(() => {
    const key = waiting.current;
    if (key === null) return;
    waiting.current = null;
    if (!focusRow(key)) return;
    // The rows around it are drawn after the scroll, and their real heights
    // can push it off the screen again: follow it while they settle.
    const el = document.activeElement;
    let left = SETTLE_FRAMES;
    const follow = () => {
      if (document.activeElement !== el) return;
      el?.querySelector("[data-row]")?.scrollIntoView({ block: "nearest" });
      if (--left > 0) requestAnimationFrame(follow);
    };
    requestAnimationFrame(follow);
  }, [focusKey, focusRow]);

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      const target = e.target as HTMLElement;
      if (target.getAttribute("role") !== "treeitem") return;
      const i = index.get(target.getAttribute(TREE_KEY_ATTR) ?? "");
      if (i === undefined) return;
      const it = items[i];
      const move = (j: number) => {
        const next = items[Math.max(0, Math.min(items.length - 1, j))];
        if (next) focusItem(next.key);
      };
      switch (e.key) {
        case "ArrowDown":
          move(i + 1);
          break;
        case "ArrowUp":
          move(i - 1);
          break;
        case "Home":
          move(0);
          break;
        case "End":
          move(items.length - 1);
          break;
        case "ArrowRight":
          if (!it.hasChildren) break;
          if (it.open) move(i + 1);
          else onToggle(it.key);
          break;
        case "ArrowLeft":
          if (it.hasChildren && it.open) onToggle(it.key);
          else if (it.parentKey) focusItem(it.parentKey);
          break;
        case "Enter":
          onActivate(it);
          break;
        default:
          return;
      }
      e.preventDefault();
    },
    [index, items, focusItem, onToggle, onActivate]
  );

  // Clicks focus the treeitem around the row too, and a link or button
  // inside a row (or its inline panel) belongs to that row's treeitem: keep
  // the roving stop on whatever was focused last, however it got focus.
  const focusInside = useRef(false);
  const onFocus = useCallback((e: FocusEvent<HTMLElement>) => {
    focusInside.current = true;
    const item = (e.target as HTMLElement).closest(`[role="treeitem"]`);
    const key = item?.getAttribute(TREE_KEY_ATTR);
    if (key) setFocusKey(key);
  }, []);
  const onBlur = useCallback(
    (e: FocusEvent<HTMLElement>) => {
      const to = e.relatedTarget as Node | null;
      // Leaving for somewhere else on the page. A focused row that is
      // removed blurs with no related target: that is not leaving.
      if (to && !containerRef.current?.contains(to)) focusInside.current = false;
    },
    [containerRef]
  );

  // The focused row vanished under the user's focus (its ancestor
  // collapsed, a refetch dropped it): hand focus to the fallback stop
  // instead of dropping it on <body>.
  useEffect(() => {
    if (!focusInside.current || focusKey === null || index.has(focusKey)) return;
    // Focus that still lives somewhere (the search box, a modal) is not ours
    // to move.
    const active = document.activeElement;
    if (active && active !== document.body) return;
    if (resolved) focusItem(resolved);
  }, [focusKey, index, resolved, focusItem]);

  return { tabbableKey, onKeyDown, onFocus, onBlur };
}
