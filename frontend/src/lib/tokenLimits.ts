import type { TokenLimitArea, TokenLimitCatalogue, TokenLimitKind, TokenLimits } from "@/api/schemas";

// The choices of a limited read token (#688). Pure: the window, the map and
// the JSON all read and write the same `Choice`.

/** Null = no limits: everything, what later versions add included. */
export type Choice = TokenLimits | null;
export type Level = "show" | "alias" | "hide";
export type Property = { area: TokenLimitArea; key: string; kind: TokenLimitKind; alias: boolean };

const RANK: Record<Level, number> = { hide: 0, alias: 1, show: 2 };

export const propertiesOf = (catalogue: TokenLimitCatalogue): Property[] =>
  catalogue.areas.flatMap((a) => a.properties.map((p) => ({ area: a.key, ...p })));

export const hasArea = (choice: Choice, area: string) => choice === null || !!choice.areas[area];

export function levelOf(choice: Choice, p: { area: string; key: string }): Level {
  if (choice === null) return "show";
  const chosen = choice.areas[p.area];
  if (chosen?.show?.includes(p.key)) return "show";
  return chosen?.alias?.includes(p.key) ? "alias" : "hide";
}

/** May `p` be at `level`, for a token that already reads `ceiling`? */
export const allowed = (ceiling: Choice, p: Property, level: Level) =>
  (level !== "alias" || p.alias) && RANK[level] <= RANK[levelOf(ceiling, p)];

function build(catalogue: TokenLimitCatalogue, areaOn: (area: string) => boolean, level: (p: Property) => Level): TokenLimits {
  const areas: TokenLimits["areas"] = {};
  for (const a of catalogue.areas) {
    if (!areaOn(a.key)) continue;
    const at = (wanted: Level) =>
      a.properties.filter((p) => level({ area: a.key, ...p }) === wanted).map((p) => p.key);
    const alias = at("alias");
    areas[a.key] = { show: at("show"), ...(alias.length > 0 && { alias }) };
  }
  return { version: catalogue.version, areas };
}

/** The same choice in the catalogue's order, "everything" spelled out. */
export const spelledOut = (catalogue: TokenLimitCatalogue, choice: Choice) =>
  build(catalogue, (a) => hasArea(choice, a), (p) => levelOf(choice, p));

export const sameChoice = (catalogue: TokenLimitCatalogue, a: Choice, b: Choice) =>
  (a === null) === (b === null) &&
  JSON.stringify(spelledOut(catalogue, a)) === JSON.stringify(spelledOut(catalogue, b));

/** `level` for the properties `pick` says, in the areas that are on. One the
 *  token can't have at that level stays as it is. */
export const setLevel = (
  catalogue: TokenLimitCatalogue,
  choice: Choice,
  ceiling: Choice,
  pick: (p: Property) => boolean,
  level: Level,
) =>
  build(
    catalogue,
    (a) => hasArea(choice, a),
    (p) => (pick(p) && allowed(ceiling, p, level) ? level : levelOf(choice, p)),
  );

/** Turned on, an area follows what the others do with each kind of
 *  information; where they disagree the property stays hidden. */
export function setArea(catalogue: TokenLimitCatalogue, choice: Choice, ceiling: Choice, area: string, on: boolean) {
  const all = propertiesOf(catalogue);
  return build(
    catalogue,
    (a) => (a === area ? on : hasArea(choice, a)),
    (p) => {
      if (p.area !== area) return levelOf(choice, p);
      const level = commonLevel(choice, all.filter((q) => q.kind === p.kind && q.area !== area));
      if (level === null || level === "mixed") return "hide";
      return allowed(ceiling, p, level) ? level : levelOf(ceiling, p);
    },
  );
}

/** The level these properties share, in the areas that are on; null when
 *  none of their areas is. */
export function commonLevel(choice: Choice, props: Property[]): Level | "mixed" | null {
  const levels = new Set(props.filter((p) => hasArea(choice, p.area)).map((p) => levelOf(choice, p)));
  if (levels.size === 0) return null;
  return levels.size === 1 ? [...levels][0] : "mixed";
}

/** What a click on these properties does next: shown, alias (where there is
 *  one), hidden, and round again. A mixed group is hidden first. */
export function nextLevel(choice: Choice, ceiling: Choice, props: Property[]): Level | null {
  const cycle: Level[] = ["show", "alias", "hide"];
  const now = commonLevel(choice, props);
  if (now === null) return null;
  if (now === "mixed") return "hide";
  const at = cycle.indexOf(now);
  const on = props.filter((p) => hasArea(choice, p.area));
  return [...cycle.slice(at + 1), ...cycle.slice(0, at)].find((l) => on.some((p) => allowed(ceiling, p, l))) ?? null;
}

/** How many properties the token reads, an alias included. */
export const countShown = (choice: Choice, props: Property[]) =>
  props.filter((p) => levelOf(choice, p) !== "hide").length;

/** Indented, with each list of properties on one line. */
export const toText = (limits: TokenLimits) =>
  JSON.stringify(limits, null, 2).replace(/\[\s+([^\]]*?)\s+\]/g, (_, body: string) => `[${body.replace(/\s*\n\s*/g, " ")}]`);

export type TextError =
  | { code: "syntax" | "areas" | "version" | "empty" }
  | { code: "area" | "list" | "property" | "alias" | "raise"; name: string };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads what a person typed. The API checks it again. */
export function fromText(catalogue: TokenLimitCatalogue, ceiling: Choice, text: string): { limits: TokenLimits } | { error: TextError } {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { error: { code: "syntax" } };
  }
  if (!isRecord(doc) || !isRecord(doc.areas)) return { error: { code: "areas" } };
  if (doc.version !== undefined && doc.version !== catalogue.version) return { error: { code: "version" } };
  const limits: TokenLimits = { version: catalogue.version, areas: {} };
  for (const [area, chosen] of Object.entries(doc.areas)) {
    const known = catalogue.areas.find((a) => a.key === area);
    if (!known) return { error: { code: "area", name: area } };
    if (chosen === null) continue;
    if (!isRecord(chosen)) return { error: { code: "list", name: area } };
    const lists = { show: chosen.show ?? [], alias: chosen.alias ?? [] };
    for (const level of ["show", "alias"] as const) {
      const list: unknown = lists[level];
      if (!Array.isArray(list)) return { error: { code: "list", name: `${area}.${level}` } };
      for (const key of list as unknown[]) {
        const p = known.properties.find((q) => q.key === key);
        const name = `${area}.${String(key)}`;
        if (!p) return { error: { code: "property", name } };
        if (level === "alias" && (!p.alias || (lists.show as unknown[]).includes(key))) return { error: { code: "alias", name } };
        if (!allowed(ceiling, { area: known.key, ...p }, level)) return { error: { code: "raise", name } };
      }
    }
    if (!hasArea(ceiling, area)) return { error: { code: "raise", name: area } };
    limits.areas[area] = lists as { show: string[]; alias: string[] };
  }
  if (Object.keys(limits.areas).length === 0) return { error: { code: "empty" } };
  return { limits: spelledOut(catalogue, limits) };
}
