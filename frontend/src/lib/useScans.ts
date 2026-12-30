import { useQuery } from "@tanstack/react-query";

import { ApiError } from "@/api/client";
import { listScans, SCANS_KEY } from "@/api/endpoints/scans";

/** What the scans found (#595), one query for every page that shows some of
 *  it. `scans` is undefined until the first answer and after a refusal; a
 *  refresh that merely fails keeps what was read. */
export function useScans() {
  const { data, error, isLoading, refetch } = useQuery({ queryKey: SCANS_KEY, queryFn: listScans });
  const refused = error instanceof ApiError && error.status >= 400 && error.status < 500;
  return { scans: refused ? undefined : data, error, isLoading, refetch };
}
