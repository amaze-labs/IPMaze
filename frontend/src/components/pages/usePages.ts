import { useQuery } from "@tanstack/react-query";

import { listPages, PAGES_KEY } from "@/api/endpoints/pages";
import { useSiteAccess } from "@/auth/siteAccess";

/** The pages, for what is shown next to something else. An access kept to
 *  some sites (#742) has none, so it doesn't ask. */
export function usePages(enabled = true) {
  const { limited } = useSiteAccess();
  return useQuery({ queryKey: PAGES_KEY, queryFn: listPages, enabled: enabled && !limited });
}
