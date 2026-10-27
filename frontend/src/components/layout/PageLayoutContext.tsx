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
