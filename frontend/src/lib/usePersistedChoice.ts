import { useCallback, useState } from "react";

/** A string choice kept in `localStorage` for this viewer. Every access is
 *  guarded: storage can be blocked, full or absent (private windows). */
export function usePersistedChoice<T extends string>(key: string, allowed: readonly T[], fallback: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const v = localStorage.getItem(key);
      return v !== null && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
    } catch {
      return fallback;
    }
  });
  const set = useCallback(
    (v: T) => {
      setValue(v);
      try {
        localStorage.setItem(key, v);
      } catch {
        // A convenience, not state: the choice just won't survive a reload.
      }
    },
    [key]
  );
  return [value, set] as const;
}
