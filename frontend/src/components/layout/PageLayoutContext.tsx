// frontend/src/components/layout/PageLayoutContext.tsx
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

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
 *  content area, edge to edge, viewport-high. Resets on unmount. */
export function useFullBleedLayout() {
  const { setFullBleed } = usePageLayout();
  useEffect(() => {
    setFullBleed(true);
    return () => setFullBleed(false);
  }, [setFullBleed]);
}
