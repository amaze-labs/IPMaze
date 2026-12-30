import type { TokenLimitArea, TokenLimitCatalogue, TokenLimitKind, TokenLimits } from "@/api/schemas";

// The choices of a limited token (#688). Pure: the window, the map and the
// JSON all read and write the same `Choice`.

/** Null = no limits: everything, what later versions add included. */
export type Choice = TokenLimits | null;
/** What the token gets of a property when it reads. */
export type Level = "show" | "alias" | "hide";
export type Property = { area: TokenLimitArea; key: string; kind: TokenLimitKind; alias: boolean; writable: boolean; readable: boolean };
/** What it does with one, or with a group of them. */
export type Mode = "none" | "read" | "write" | "both";
/** What it does with whole records. */
export type RecordAction = "create" | "delete";
/** `readOnly`: the token can't write, so nothing here offers it. */
export type Catalogue = TokenLimitCatalogue & { readOnly?: boolean };

/** The catalogue of a token that only reads: nothing in it can be written, so
 *  what is only sent to IPMaze and the purposes that write are out. */
export const forReader = (catalogue: TokenLimitCatalogue): Catalogue => ({
  ...catalogue,
  readOnly: true,
  areas: catalogue.areas.map((a) => ({ ...a, properties: a.properties.filter((p) => p.readable).map((p) => ({ ...p, writable: false })) })),
  purposes: catalogue.purposes.filter((p) => !p.limits || !changes(p.limits)),
});

/** Whether the limits let anything be written, created or deleted. */
export const changes = (limits: TokenLimits) =>
  Object.values(limits.areas).some((a) => a && (!!a.write?.length || a.create || a.delete));

export const propertiesOf = (catalogue: Catalogue): Property[] =>
  catalogue.areas.flatMap((a) => a.properties.map((p) => ({ area: a.key, ...p })));

export const hasArea = (choice: Choice, area: string) => choice === null || !!choice.areas[area];

export function levelOf(choice: Choice, p: { area: string; key: string; readable?: boolean }): Level {
  if (p.readable === false) return "hide";
  if (choice === null) return "show";
  const chosen = choice.areas[p.area];
  if (chosen?.show?.includes(p.key)) return "show";
  return chosen?.alias?.includes(p.key) ? "alias" : "hide";
}

export const writes = (choice: Choice, p: Property) =>
  p.writable && (choice === null || !!choice.areas[p.area]?.write?.includes(p.key));

/** Whether the area has records that a token creates or deletes. */
export const hasRecords = (catalogue: Catalogue, area: string) =>
  !!catalogue.areas.find((a) => a.key === area)?.records;

/** Whether the token creates, or deletes, the records of an area. */
export const does = (catalogue: Catalogue, choice: Choice, action: RecordAction, area: string) =>
  !catalogue.readOnly && hasRecords(catalogue, area) && (choice === null || !!choice.areas[area]?.[action]);

type State = { level: Level; write: boolean };
const stateOf = (choice: Choice, p: Property): State => ({ level: levelOf(choice, p), write: writes(choice, p) });

/** Only a name has an alias, what IPMaze works out nobody writes, and what is
 *  only sent to it nobody reads. */
const allowed = (p: Property, s: State): State => ({
  level: !p.readable || (s.level === "alias" && !p.alias) ? "hide" : s.level,
  write: s.write && p.writable,
});

function build(
  catalogue: Catalogue,
  areaOn: (area: string) => boolean,
  state: (p: Property) => State,
  action: (action: RecordAction, area: string) => boolean,
): TokenLimits {
  const areas: TokenLimits["areas"] = {};
  for (const a of catalogue.areas) {
    if (!areaOn(a.key)) continue;
    const props = a.properties.map((p) => ({ key: p.key, ...allowed({ area: a.key, ...p }, state({ area: a.key, ...p })) }));
    const keys = (pick: (p: State) => boolean) => props.filter(pick).map((p) => p.key);
    const alias = keys((p) => p.level === "alias");
    const write = keys((p) => p.write);
    areas[a.key] = {
      show: keys((p) => p.level === "show"),
      ...(alias.length > 0 && { alias }),
      ...(write.length > 0 && { write }),
      ...(action("create", a.key) && { create: true }),
      ...(action("delete", a.key) && { delete: true }),
    };
  }
  return { version: catalogue.version, areas };
}

/** The same choice in the catalogue's order, "everything" spelled out. */
export const spelledOut = (catalogue: Catalogue, choice: Choice) =>
  build(catalogue, (a) => hasArea(choice, a), (p) => stateOf(choice, p), (what, a) => does(catalogue, choice, what, a));

export const sameChoice = (catalogue: Catalogue, a: Choice, b: Choice) =>
  (a === null) === (b === null) &&
  JSON.stringify(spelledOut(catalogue, a)) === JSON.stringify(spelledOut(catalogue, b));

const idOf = (p: Property) => `${p.area}.${p.key}`;

/** The same choice with `next` for these properties, in the areas that are on. */
function change(catalogue: Catalogue, choice: Choice, props: Property[], next: (p: Property) => State) {
  const picked = new Set(props.map(idOf));
  return build(
    catalogue,
    (a) => hasArea(choice, a),
    (p) => (picked.has(idOf(p)) ? next(p) : stateOf(choice, p)),
    (what, a) => does(catalogue, choice, what, a),
  );
}

/** Read, written, both or neither. One already read as an alias stays so. */
export const setMode = (catalogue: Catalogue, choice: Choice, props: Property[], mode: Mode) =>
  change(catalogue, choice, props, (p) => {
    const level = levelOf(choice, p);
    const reads = mode === "read" || mode === "both";
    return { level: !reads ? "hide" : level === "hide" ? "show" : level, write: mode === "write" || mode === "both" };
  });

/** An alias in place of the name, for those that are read. */
export const setAlias = (catalogue: Catalogue, choice: Choice, props: Property[], on: boolean) =>
  change(catalogue, choice, props, (p) => {
    const { level, write } = stateOf(choice, p);
    return { level: level === "hide" || !p.alias ? level : on ? "alias" : "show", write };
  });

/** A whole area: closed, or open with every property the same. */
export function setArea(catalogue: Catalogue, choice: Choice, area: TokenLimitArea, mode: Mode) {
  const { [area]: before, ...others } = spelledOut(catalogue, choice).areas;
  if (mode === "none") return spelledOut(catalogue, { version: catalogue.version, areas: others });
  const open: TokenLimits = { version: catalogue.version, areas: { ...others, [area]: before ?? {} } };
  return setMode(catalogue, open, propertiesOf(catalogue).filter((p) => p.area === area), mode);
}

/** Creating takes the properties a new record can't do without: turned on, it
 *  makes them writable too. */
export function setAction(catalogue: Catalogue, choice: Choice, action: RecordAction, areas: string[], on: boolean) {
  const needs = new Set(
    action === "create" && on
      ? catalogue.areas.filter((a) => areas.includes(a.key)).flatMap((a) => a.create_needs.map((k) => `${a.key}.${k}`))
      : [],
  );
  return build(
    catalogue,
    (a) => hasArea(choice, a),
    (p) => {
      const now = stateOf(choice, p);
      return needs.has(idOf(p)) ? { ...now, write: true } : now;
    },
    (what, a) => (what === action && areas.includes(a) ? on : does(catalogue, choice, what, a)),
  );
}

/** What keeps the token from creating in an area where it may: the properties
 *  a new record needs and it doesn't write. */
export function missingToCreate(catalogue: Catalogue, choice: Choice, area: string): string[] {
  const known = catalogue.areas.find((a) => a.key === area);
  if (!known || !does(catalogue, choice, "create", area)) return [];
  const all = propertiesOf(catalogue).filter((p) => p.area === area);
  return known.create_needs.filter((k) => !all.some((p) => p.key === k && writes(choice, p)));
}

/** What these properties share, in the areas that are on; null when none of
 *  their areas is. One that nobody can write, or read, doesn't make a group
 *  mixed. */
export function commonMode(choice: Choice, props: Property[]): Mode | "mixed" | null {
  const on = props.filter((p) => hasArea(choice, p.area));
  if (on.length === 0) return null;
  const written = new Set(on.filter((p) => p.writable).map((p) => writes(choice, p)));
  const reading = new Set(on.filter((p) => p.readable).map((p) => levelOf(choice, p) !== "hide"));
  if (written.size > 1 || reading.size > 1) return "mixed";
  const write = written.has(true);
  const read = reading.has(true);
  if (write) return read ? "both" : "write";
  return read ? "read" : "none";
}

/** Whether the names it reads are all aliases; null when it reads none. */
export function commonAlias(choice: Choice, props: Property[]): boolean | null {
  const levels = props.filter((p) => p.alias).map((p) => levelOf(choice, p)).filter((l) => l !== "hide");
  return levels.length === 0 ? null : levels.every((l) => l === "alias");
}

/** The modes a group can take: reading and writing only where something can
 *  be read, or written. */
export function modesOf(props: Property[]): Mode[] {
  const read = props.some((p) => p.readable);
  const write = props.some((p) => p.writable);
  return ["none", ...(read ? ["read" as const] : []), ...(write ? ["write" as const] : []), ...(read && write ? ["both" as const] : [])];
}

/** What a click on these properties does next: read, written, both, neither,
 *  and round again. A mixed group is closed first. */
export function nextMode(choice: Choice, props: Property[]): Mode | null {
  const now = commonMode(choice, props);
  if (now === null) return null;
  if (now === "mixed") return "none";
  const modes = modesOf(props.filter((p) => hasArea(choice, p.area)));
  return modes[(modes.indexOf(now) + 1) % modes.length];
}

/** How many properties there are to read. */
export const countReadable = (props: Property[]) => props.filter((p) => p.readable).length;
/** How many properties the token reads, an alias included. */
export const countRead = (choice: Choice, props: Property[]) =>
  props.filter((p) => levelOf(choice, p) !== "hide").length;
/** How many it changes. */
export const countWritten = (choice: Choice, props: Property[]) => props.filter((p) => writes(choice, p)).length;

/** Indented, with each list of properties on one line. */
export const toText = (limits: TokenLimits) =>
  JSON.stringify(limits, null, 2).replace(/\[\s+([^\]]*?)\s+\]/g, (_, body: string) => `[${body.replace(/\s*\n\s*/g, " ")}]`);

export type TextError =
  | { code: "syntax" | "areas" | "version" | "empty" }
  | { code: "area" | "list" | "property" | "alias" | "readOnly" | "notReadable" | "notWritable" | "noRecords" | "flag"; name: string };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads what a person typed. The API checks it again. */
export function fromText(catalogue: Catalogue, text: string): { limits: TokenLimits } | { error: TextError } {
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
    const lists: Record<"show" | "alias" | "write", string[]> = { show: [], alias: [], write: [] };
    for (const which of ["show", "alias", "write"] as const) {
      const list = chosen[which] ?? [];
      if (!Array.isArray(list)) return { error: { code: "list", name: `${area}.${which}` } };
      for (const key of list as unknown[]) {
        const p = known.properties.find((q) => q.key === key);
        const name = `${area}.${String(key)}`;
        if (!p) return { error: { code: "property", name } };
        if (which !== "write" && !p.readable) return { error: { code: "notReadable", name } };
        if (which === "alias" && (!p.alias || lists.show.includes(p.key))) return { error: { code: "alias", name } };
        if (which === "write" && !p.writable) return { error: { code: catalogue.readOnly ? "readOnly" : "notWritable", name } };
        lists[which].push(p.key);
      }
    }
    const flags = { create: false, delete: false };
    for (const which of ["create", "delete"] as const) {
      const flag = chosen[which] ?? false;
      const name = `${area}.${which}`;
      if (typeof flag !== "boolean") return { error: { code: "flag", name } };
      if (flag && catalogue.readOnly) return { error: { code: "readOnly", name } };
      if (flag && !known.records) return { error: { code: "noRecords", name: area } };
      flags[which] = flag;
    }
    limits.areas[area] = { ...lists, ...flags };
  }
  if (Object.keys(limits.areas).length === 0) return { error: { code: "empty" } };
  return { limits: spelledOut(catalogue, limits) };
}
