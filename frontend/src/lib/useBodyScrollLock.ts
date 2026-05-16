import { useEffect } from "react";

// Reference-counted body scroll lock. Multiple components can hold the
// lock at once (e.g. a modal opens while a mobile drawer is already
// open) and we only restore `document.body.style.overflow` to its
// pre-lock value once every holder has released. Without the count,
// the inner component's cleanup would unlock the body while the outer
// one still expects it locked.

let lockCount = 0;
let original: string | null = null;

export function useBodyScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    if (lockCount === 0) {
      original = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    lockCount += 1;
    return () => {
      lockCount -= 1;
      if (lockCount === 0) {
        document.body.style.overflow = original ?? "";
        original = null;
      }
    };
  }, [active]);
}
