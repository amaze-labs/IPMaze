import { useEffect } from "react";

/** The tab title (#328): the parts given, most specific first, then the
 *  app — `10.10.10.0/24 - Networks - IPMaze`. Empty parts are skipped, so a
 *  detail page can pass its object's name before it has loaded. */
export function usePageTitle(...parts: (string | null | undefined)[]) {
  const title = [...parts.filter(Boolean), "IPMaze"].join(" - ");
  useEffect(() => {
    document.title = title;
  }, [title]);
}
