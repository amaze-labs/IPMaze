/**
 * Pages being written and not saved yet (#639). The editor is a page, not a
 * modal: the sidebar, a link or the search can leave it. So what was typed is
 * kept here until it is saved or discarded, and the page offers it again.
 * In memory only: closing the tab asks first, an app update waits
 * (`data-keep-page`, `lib/updateGate.ts`), signing out drops them. A session
 * that merely expired doesn't: sessions last a fixed time, and the one who
 * was writing signs in again and finds the text.
 */
import { useSyncExternalStore } from "react";

export interface PageDraft {
  title: string;
  body: string;
  /** The revision it was started on; null = a page not created yet. */
  revision: number | null;
}

/** The id a page not created yet goes by, in the drafts and in the URL. */
export const NEW_PAGE = "new";

const drafts = new Map<string, PageDraft>();
/** Whose they are: another account signing in never sees them. */
let owner: string | null = null;
const listeners = new Set<() => void>();
const tell = () => {
  document.documentElement.toggleAttribute("data-keep-page", drafts.size > 0);
  listeners.forEach((l) => l());
};

/** A new page belongs to the workspace it was started in. */
const keyOf = (scope: string | null, pageId: string) => `${scope ?? "personal"}/${pageId}`;

export const getPageDraft = (scope: string | null, pageId: string) => drafts.get(keyOf(scope, pageId));

/** `null` drops it. */
export function setPageDraft(scope: string | null, pageId: string, draft: PageDraft | null): void {
  const key = keyOf(scope, pageId);
  const had = drafts.has(key);
  if (draft) drafts.set(key, draft);
  else drafts.delete(key);
  if (had !== !!draft) tell();
}

export function clearPageDrafts(): void {
  if (!drafts.size) return;
  drafts.clear();
  tell();
}

export function claimPageDrafts(userId: string): void {
  if (owner !== userId) clearPageDrafts();
  owner = userId;
}

/** Whether there is one, kept up to date (not its text, typed key by key). */
export function useHasPageDraft(scope: string | null, pageId: string): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => drafts.has(keyOf(scope, pageId)),
  );
}

window.addEventListener("beforeunload", (e) => {
  if (drafts.size) e.preventDefault();
});
