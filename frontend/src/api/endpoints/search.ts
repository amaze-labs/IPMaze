import { apiFetch } from "@/api/client";
import { type SearchAnswer, SearchAnswerSchema } from "@/api/schemas";

/** What the text finds in a workspace too large to search here (#752).
 *  `applianceKinds`: the kinds it names in the user's language, which the API
 *  doesn't know. */
export async function search(query: string, applianceKinds: string[], signal?: AbortSignal): Promise<SearchAnswer> {
  const params = new URLSearchParams([["q", query], ...applianceKinds.map((k) => ["appliance_kinds", k])]);
  return SearchAnswerSchema.parse(await apiFetch<unknown>(`/api/search?${params}`, { signal }));
}
