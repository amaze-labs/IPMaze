import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { ApiError } from "@/api/client";
import { CHOSEN_MAX, type ChoiceContext, type ChoicePurpose, searchChoices } from "@/api/endpoints/search";
import { isUpstreamDown, useOfflineStatus } from "@/api/offlineCache";
import type { Choice } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import type { RemoteItems } from "@/components/ui/fields";

/** Under `["search"]`: `invalidateWiring` and whoever saves a record a picker
 *  may be showing ask again with it. */
export const CHOICES_KEY = ["search", "choices"] as const;

/** How long the typing rests before the API is asked, as in the search. */
export const PAUSE_MS = 200;
const ONE_LIMIT = 20;
const MANY_LIMIT = 50;
/** The API's own limit: how long a text it takes. */
const Q_MAX = 200;

export const isDown = (error: unknown) => error instanceof ApiError && (error.status === 0 || isUpstreamDown(error.status));

interface Options {
  /** The picked id (a picker of one), or ids (of several). */
  value: string | null | undefined | readonly string[];
  /** Of one: what the field shows once it is picked. That text is not a search. */
  label?: (choice: Choice) => string;
  /** False while the picker isn't on screen, or what it is asked about isn't
   *  known yet. */
  enabled?: boolean;
  /** The ends that take another plug too. */
  all?: boolean;
  /** Ids the form names outside the field. */
  beside?: readonly string[];
  /** Rows the form has already, by name at least. */
  known?: readonly Choice[];
}

export interface ChoiceSource {
  /** The first rows, then the picked ones that are not among them. */
  items: Choice[];
  /** A row by id, as last seen: undefined until it has come. */
  get: (id: string | null | undefined) => Choice | undefined;
  /** Whether its row answers what is asked about NOW: one seen before another
   *  network was picked has its name right, and its interface there wrong. */
  current: (id: string) => boolean;
  /** What the pickers and `ComboBoxInput` take next to `items`. */
  remote: RemoteItems;
}

const NONE: readonly Choice[] = [];
const NO_IDS: readonly string[] = [];

/**
 * What a form's picker offers, asked of the API while one types (#752): no form
 * has the workspace's hosts, interfaces or appliances. The server says who is
 * eligible; the rows are the first few, in its order. The picked ones are asked
 * for by id with them, so a saved value has its name whether or not it could be
 * picked today. Always the server, in a small workspace too: offline nothing
 * can be saved, and the picker says so.
 */
export function useChoices(
  purpose: ChoicePurpose,
  about: ChoiceContext,
  { value, label, enabled = true, all = false, beside = NO_IDS, known = NONE }: Options,
): ChoiceSource {
  const { t } = useTranslation("layout");
  const { offline } = useOfflineStatus();
  const { activeTenantId } = useTenant();
  const many = Array.isArray(value);
  const picked = useMemo(() => (many ? [...(value as string[])] : value ? [value as string] : []), [many, value]);

  // Every row seen, so that a name doesn't go when a later answer fails; never
  // another workspace's.
  const seen = useRef({ tenant: activeTenantId, rows: new Map<string, Choice>(), about: new Map<string, string>() });
  if (seen.current.tenant !== activeTenantId) seen.current = { tenant: activeTenantId, rows: new Map(), about: new Map() };
  const { rows, about: saidOf } = seen.current;
  for (const c of known) if (!rows.has(c.id)) rows.set(c.id, c);

  const [typed, setTyped] = useState("");
  const shown = !many && picked[0] ? rows.get(picked[0]) : undefined;
  // The name of what is picked, which the field writes itself, is not a search.
  const q = shown && typed === label?.(shown) ? "" : typed.trim().slice(0, Q_MAX);
  const [rested, setRested] = useState("");
  useEffect(() => {
    if (!q) return setRested("");
    const timer = setTimeout(() => setRested(q), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [q]);
  const settled = !q || rested === q;

  const asks = enabled && !offline;
  const context = JSON.stringify(Object.entries(about).filter(([, id]) => id).sort());
  // The picked ones whose name isn't known come first, were they ever too many.
  const names = new Set(known.map((c) => c.id));
  const wanted = [...new Set([...picked, ...beside])];
  // More than one question takes: those with no answer yet go first, until every one has had it.
  const waits = (id: string) => wanted.length > CHOSEN_MAX && saidOf.get(id) !== context;
  const chosen = [...wanted]
    .sort((a, b) => Number(waits(b)) - Number(waits(a)) || Number(names.has(a)) - Number(names.has(b)) || a.localeCompare(b))
    .slice(0, CHOSEN_MAX);
  const limit = many ? MANY_LIMIT : ONE_LIMIT;
  const asked = useQuery({
    // Nothing of before when the form opens again.
    queryKey: [...CHOICES_KEY, asks ? activeTenantId : "closed", purpose, context, { all, q, chosen }],
    queryFn: ({ signal }) => searchChoices({ purpose, about, q, chosen, all, apart: many, limit }, signal),
    enabled: asks && settled,
    // The older text's rows while the new ones come, never those of another
    // workspace or of another question.
    placeholderData: (previous, query) =>
      asks && query?.queryKey[2] === activeTenantId && query?.queryKey[3] === purpose && query?.queryKey[4] === context
        ? previous
        : undefined,
    staleTime: 0,
    gcTime: 0,
    retry: (failures, error) => failures < 1 && !isDown(error),
  });
  const answer = asks ? asked.data : undefined;
  for (const c of [...(answer?.choices ?? []), ...(answer?.chosen ?? [])]) {
    rows.set(c.id, c);
    saidOf.set(c.id, context);
  }
  // Asked by id and not in the answer: gone, and that is an answer too.
  if (answer && !asked.isPlaceholderData) for (const id of chosen) saidOf.set(id, context);
  const [, askTheRest] = useReducer((n: number) => n + 1, 0);
  const more = !!answer && !asked.isPlaceholderData && wanted.some(waits);
  useEffect(() => {
    if (more) askTheRest();
  }, [more, asked.data]);

  const failed = settled && asked.isError && (!answer || asked.isPlaceholderData);
  const problem = offline || (failed && isDown(asked.error)) ? t("picker.needsConnection") : failed ? t("picker.failed") : null;
  const searching = !problem && (!asks || !settled || !answer || asked.isPlaceholderData);

  const first = problem ? NONE : (answer?.choices ?? NONE);
  const offered = new Set(first.map((c) => c.id));
  const rest = picked.flatMap((id) => (offered.has(id) ? [] : (rows.get(id) ?? [])));
  const perKind = new Map<string, number>();
  for (const c of first) perKind.set(c.kind, (perKind.get(c.kind) ?? 0) + 1);

  const { refetch, isError } = asked;
  const onText = useCallback((text: string) => setTyped(text), []);
  const onOpen = useCallback(() => {
    if (isError && asks) void refetch();
  }, [isError, asks, refetch]);

  return {
    items: [...first, ...rest],
    get: (id) => (id ? rows.get(id) : undefined),
    current: (id) => saidOf.get(id) === context,
    remote: {
      q,
      searching,
      problem,
      more: [...perKind.values()].some((n) => n >= limit),
      offered: (id) => offered.has(id),
      onText,
      onOpen,
    },
  };
}
