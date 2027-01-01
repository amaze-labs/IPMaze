import { apiFetch } from "@/api/client";
import { type Choice, type ChoicesAnswer, ChoicesAnswerSchema, type SearchAnswer, SearchAnswerSchema } from "@/api/schemas";

/** What the text finds in a workspace too large to search here (#752).
 *  `applianceKinds`, `inLineKinds`: the kinds it names in the user's language,
 *  which the API doesn't know. */
export async function search(
  query: string,
  applianceKinds: string[],
  inLineKinds: string[],
  signal?: AbortSignal,
): Promise<SearchAnswer> {
  const params = new URLSearchParams([
    ["q", query],
    ...applianceKinds.map((k) => ["appliance_kinds", k]),
    ...inLineKinds.map((k) => ["in_line_kinds", k]),
  ]);
  return SearchAnswerSchema.parse(await apiFetch<unknown>(`/api/search?${params}`, { signal }));
}

/** What a picker is for: the API says who is eligible (`search_choices.py`). */
export type ChoicePurpose =
  | "host"
  | "record"
  | "node"
  | "interface"
  | "appliance"
  | "uplink"
  | "bridge"
  | "bond"
  | "mesh_peer"
  | "address_holder";

/** The ids the API names in one request. */
export const CHOSEN_MAX = 100;

/** What a purpose is asked about; null and missing are the same. */
export type ChoiceContext = Partial<
  Record<"host_id" | "interface_id" | "port_id" | "appliance_id" | "bond_id" | "site_id" | "network_id", string | null>
>;

export interface ChoicesQuery {
  purpose: ChoicePurpose;
  about: ChoiceContext;
  q: string;
  /** Ids already picked: their rows come back apart, whatever they are. */
  chosen: string[];
  /** The ends that take another plug too. */
  all: boolean;
  /** Keep the picked ones out of the first rows: a picker of several. */
  apart: boolean;
  limit: number;
}

export async function searchChoices(
  { purpose, about, q, chosen, all, apart, limit }: ChoicesQuery,
  signal?: AbortSignal,
): Promise<ChoicesAnswer> {
  const params = new URLSearchParams({ purpose, limit: String(limit) });
  for (const [name, id] of Object.entries(about)) if (id) params.set(name, id);
  if (q) params.set("q", q);
  if (all) params.set("all", "true");
  if (apart) params.set("apart", "true");
  for (const id of chosen) params.append("chosen", id);
  return ChoicesAnswerSchema.parse(await apiFetch<unknown>(`/api/search/choices?${params}`, { signal }));
}

/** The hosts and the appliances with these ids, as many as the API names at a
 *  time in each request. */
export async function namesOf(ids: string[]): Promise<Choice[]> {
  const asks: Promise<ChoicesAnswer>[] = [];
  for (let i = 0; i < ids.length; i += CHOSEN_MAX)
    asks.push(searchChoices({ purpose: "record", about: {}, q: "", chosen: ids.slice(i, i + CHOSEN_MAX), all: false, apart: false, limit: 1 }));
  return (await Promise.all(asks)).flatMap((a) => a.chosen);
}
