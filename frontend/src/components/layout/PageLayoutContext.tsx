import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";

interface PageLayoutState {
  fullBleed: boolean;
  setFullBleed: (v: boolean) => void;
}

const Ctx = createContext<PageLayoutState>({ fullBleed: false, setFullBleed: () => {} });

export function PageLayoutProvider({ children }: { children: ReactNode }) {
  const [fullBleed, setFullBleed] = useState(false);
  return <Ctx.Provider value={{ fullBleed, setFullBleed }}>{children}</Ctx.Provider>;
}

export const usePageLayout = () => useContext(Ctx);

/** The page column every non-full-bleed page sits in. A full-bleed page whose
 *  head must not move when it switches in and out of full-bleed (Hosts, #261)
 *  lays its head out in the same column, with `PAGE_TOP` above it. */
export const PAGE_COLUMN = "mx-auto w-full max-w-[1400px] px-4 sm:px-6 md:px-10";
export const PAGE_TOP = "pt-6 sm:pt-8 md:pt-10";

/** Opt the current page out of the 1400px container: it gets the whole
 *  content area, edge to edge, viewport-high. Resets on unmount, and when
 *  `on` turns false (a page that is full-bleed in one view only, #260). A
 *  layout effect, so the shell switches before the first paint: a passive
 *  effect would paint one frame of the page inside the padded container. */
export function useFullBleedLayout(on = true) {
  const { setFullBleed } = usePageLayout();
  useLayoutEffect(() => {
    setFullBleed(on);
    return () => setFullBleed(false);
  }, [on, setFullBleed]);
}
