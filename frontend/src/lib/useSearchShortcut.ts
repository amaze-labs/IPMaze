import { useEffect, useRef, type RefObject } from "react";

export interface SearchShortcutHandlers {
  /** Esc while the search has focus — usually clears it. */
  onEscape: () => void;
  /** Enter while the search has focus — e.g. open the lone result. */
  onEnter?: () => void;
}

/**
 * The list pages' search keys: "/" focuses the search box (unless the user
 * is already typing somewhere), Esc and Enter inside it call the handlers.
 *
 * - Capture phase, and "/" is stopped there, so the app-wide "/" palette
 *   doesn't open on top of the page's own search.
 * - A modal owns the keyboard: nothing happens while focus is inside a
 *   dialog, so "/" never pulls focus out from under it.
 *
 * The handlers are read at key time, so they may close over fresh state
 * without re-registering the listener.
 */
export function useSearchShortcut(
  ref: RefObject<HTMLInputElement | null>,
  handlers: SearchShortcutHandlers,
) {
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (el?.closest('[role="dialog"], [role="alertdialog"]')) return;
      const inSearch = el !== null && el === ref.current;
      const typing =
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        (el as HTMLElement | null)?.isContentEditable;
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        ref.current?.focus();
      } else if (e.key === "Escape" && inSearch) {
        latest.current.onEscape();
      } else if (e.key === "Enter" && inSearch) {
        latest.current.onEnter?.();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [ref]);
}
