import type { QueryClient } from "@tanstack/react-query";

export const COUNTS_KEY = ["counts"];

/**
 * The sidebar's counts are asked again after every mutation, here and not in
 * each of them: a delete takes other records with it, and a save of several
 * steps that fails halfway has already written some. When it is OVER, its own
 * callbacks included, and not from the cache's `onSettled`, which runs before
 * the mutation's: one that ends the session or leaves the workspace would send
 * a request there is no access for any more.
 */
export function refreshCountsAfterWrites(queryClient: QueryClient) {
  queryClient.getMutationCache().subscribe((event) => {
    if (event.type !== "updated") return;
    if (event.action.type !== "success" && event.action.type !== "error") return;
    void queryClient.invalidateQueries({ queryKey: COUNTS_KEY });
  });
}
