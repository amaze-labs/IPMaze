import { useCallback, useMemo, useState } from "react";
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

/**
 * Roving tabindex + the WAI-ARIA tree keys, over the visible items in
 * display order. One item is tabbable (the last focused one, else the first
 * visible); the others are reachable only with the arrows:
 * ↑/↓ previous/next, Home/End first/last, → expand (or step into the first
 * child when already open), ← collapse (or step out to the parent), Enter
 * activates. Keys are acted on only when a treeitem itself has focus, so a
 * button or link inside a row, or the inline panel, keeps its own keys.
 */
export function useTreeKeyboard({
  items,
  containerRef,
  onToggle,
  onActivate,
}: {
  items: TreeItemInfo[];
  containerRef: RefObject<HTMLElement | null>;
  onToggle: (key: string) => void;
  onActivate: (item: TreeItemInfo) => void;
}) {
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const index = useMemo(() => new Map(items.map((it, i) => [it.key, i])), [items]);
  const tabbableKey = focusKey !== null && index.has(focusKey) ? focusKey : (items[0]?.key ?? null);

  const focusItem = useCallback(
    (key: string) => {
      setFocusKey(key);
      const el = containerRef.current?.querySelector<HTMLElement>(`[${TREE_KEY_ATTR}="${CSS.escape(key)}"]`);
      if (!el) return;
      // The treeitem wraps its whole subtree: let the browser scroll to the
      // row, not to the top of a tall group.
      el.focus({ preventScroll: true });
      (el.firstElementChild as HTMLElement | null)?.scrollIntoView({ block: "nearest" });
    },
    [containerRef]
  );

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

  // Clicks focus the treeitem around the row too: keep the roving stop on
  // whatever was focused last, however it got focus.
  const onFocus = useCallback((e: FocusEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (target.getAttribute("role") !== "treeitem") return;
    const key = target.getAttribute(TREE_KEY_ATTR);
    if (key) setFocusKey(key);
  }, []);

  return { tabbableKey, onKeyDown, onFocus };
}
