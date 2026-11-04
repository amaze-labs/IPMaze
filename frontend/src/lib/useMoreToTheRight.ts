import { useEffect, useState } from "react";

/** True while the horizontal scroller inside `host` (its first child) has
 *  more content to the right than it shows — what a right-edge fade says.
 *  The scroller is measured from the outside, so it stays untouched. Re-checks
 *  on scroll, on a resize and when its children change (pills that arrive
 *  with a query). Shared by the panel layout preview and the hosts toolbar. */
export function useMoreToTheRight(host: HTMLElement | null) {
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = host?.firstElementChild as HTMLElement | null | undefined;
    if (!el) {
      setMore(false);
      return;
    }
    const update = () => setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    const mo = new MutationObserver(update);
    mo.observe(el, { childList: true, subtree: true });
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
      mo.disconnect();
    };
  }, [host]);
  return more;
}
