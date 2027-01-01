import type { QueryClient } from "@tanstack/react-query";

export const COUNTS_KEY = ["counts"];

/**
 * The sidebar's counts are asked again after every mutation, here and not in
 * each of them: a delete takes other records with it, and a save of several
 * steps that fails halfway has already written some. So are the in-line
 * devices on screen (#749): what passes through them changes with a cable, a
 * line, a host, an appliance, a site. When it is OVER, its own
 * callbacks included, and not from the cache's `onSettled`, which runs before
 * the mutation's: one that ends the session or leaves the workspace would send
 * a request there is no access for any more.
 */
export function refreshAfterWrites(queryClient: QueryClient) {
  queryClient.getMutationCache().subscribe((event) => {
    if (event.type !== "updated") return;
    if (event.action.type !== "success" && event.action.type !== "error") return;
    void queryClient.invalidateQueries({ queryKey: COUNTS_KEY });
    void queryClient.invalidateQueries({ queryKey: ["in-line-devices"] });
  });
}
