import { useQuery } from "@tanstack/react-query";

import { getTokenLimits } from "@/api/endpoints/tokenLimits";

/** What a token can be limited to: the areas, their properties and the
 *  purposes. It changes only with the version of IPMaze. */
export const useTokenLimits = (enabled = true) =>
  useQuery({ queryKey: ["token-limits"], queryFn: getTokenLimits, staleTime: Infinity, enabled });
