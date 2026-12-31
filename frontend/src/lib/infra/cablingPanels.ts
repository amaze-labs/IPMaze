import type { InLineDevice, PathStep } from "@/api/schemas";
import { fanLevels, levelAmong, levelsH, levelY, placeFan, spareX, stackFan, fanW, type CablingLayout, type FanBox, type TurnedWire } from "@/lib/infra/cablingFans";
import { COL, type Drawing, textW } from "@/lib/infra/draw";
import { stepText } from "@/lib/inLine";
import i18n from "@/i18n";

/**
 * What sits in the middle of a cable (#749), in the Cabling drawing.
 *
 * A patch panel of the site is drawn once, with its positions, below the
 * switches: the cables come into it from above and go on below, to the boxes
 * that hang from it (`panelTree`) or into another panel. Everything else (a
 * wall socket, an injector, a panel of another site) is a tag on the cable,
 * just before the box it leads to.
 *
 * This module knows neither hosts nor appliances: `cabling.ts` hands it boxes
 * that draw themselves.
 */

/** A device on a cable, as a tag. */
export interface Tag { text: string; poe: boolean }
export const TAGH = 38;
const PILL = 22;
export const tagW = (t: Tag) => textW(t.text, 13) + 16 + (t.poe ? 12 : 0);
export const tagOf = (s: PathStep): Tag => ({ text: stepText(s), poe: s.kind === "poe_injector" });

/** Drawn over its wire, its middle at `cx`, `cy`. */
export function drawTag(d: Drawing, cx: number, cy: number, t: Tag) {
  const w = tagW(t), x = cx - w / 2;
  d.rect({ x, y: cy - PILL / 2, width: w, height: PILL, strokeColor: COL.inLine, backgroundColor: COL.inLineBg });
  if (t.poe) d.ellipse({ x: x + 7, y: cy - 4, width: 8, height: 8, strokeColor: COL.poe, backgroundColor: COL.poe });
  d.text({ x: x + 8 + (t.poe ? 12 : 0), y: cy - 8, text: t.text, size: 13 });
}

/** The last stretch of a cable through its tags to a box: the tags stand
 *  between `near` (the side the cable comes from) and the box, `dir` away. It
 *  comes straight down (or up) at `x`, or from a lane into the first tag, over
 *  the box's left edge. Returns where the cable coming at `x` ends; `draw`
 *  does the rest, over it. */
export function throughTags(tags: Tag[], x: number, near: number, dir: 1 | -1, boxLeft: number | null) {
  const w = Math.max(...tags.map(tagW)), cx = boxLeft == null ? x : boxLeft + 12 + w / 2;
  const first = near + (dir * TAGH) / 2;
  return {
    end: (boxLeft == null ? [[x, near + dir * tags.length * TAGH]] : [[x, first], [cx, first]]) as [number, number][],
    draw: (d: Drawing, labels: (() => void)[], look: Look) => {
      if (boxLeft != null) d.line([[cx, first], [cx, near + dir * tags.length * TAGH]], look);
      labels.push(() => tags.forEach((t, k) => drawTag(d, cx, first + dir * k * TAGH, t)));
    },
  };
}
/** Where the `k`th further cable of a box comes in when its first one goes
 *  through tags: right of them, they aren't on it. */
export const pastTags = (tags: Tag[], b: { size: { w: number }; spare: number }, k: number) => {
  if (!tags.length) return spareX(b, k);
  const from = Math.max(...tags.map(tagW)) / 2 + 8, room = Math.max(6, b.size.w / 2 - 10 - from);
  return from + (k - 1) * Math.min(14, room / Math.max(1, b.spare));
};

type Look = { strokeColor: string; strokeWidth: number };
/** A position of a patch panel, on the way of a cable. */
export interface Stop { id: string; position: number }
/** A cable that comes down from the switches, by the port it leaves (`key`). */
export interface Run { key: string; stops: Stop[]; look: Look }

/** The panels that are drawn, each under the one its cables come from: null
 *  straight under the switches. One reached in two ways hangs from the
 *  switches, so that it is there once. */
export function panelParents(paths: Stop[][]): Map<string, string | null> {
  const before = new Map<string, Set<string | null>>();
  for (const stops of paths) stops.forEach((s, i) => before.set(s.id, (before.get(s.id) ?? new Set()).add(stops[i - 1]?.id ?? null)));
  return new Map([...before].map(([id, from]) => [id, from.size === 1 ? [...from][0] : null]));
}

/** A cable's way through the drawn panels: from its last one up to the
 *  switches. A panel it goes through and that isn't on that way is a tag. */
export function wayThrough(stops: Stop[], parents: Map<string, string | null>): Stop[] {
  let i = stops.length - 1;
  while (i > 0 && parents.get(stops[i].id) != null) i--;
  return stops.slice(Math.max(0, i));
}

/** A host or an appliance at the end of a cable. `w` is what it takes with all
 *  that hangs from it, both sides of its middle, `extra` beyond its box. */
export interface Leaf {
  runs: Run[]; // the one it hangs by, then its others
  tags: Tag[];
  size: { w: number; h: number };
  w: number;
  extra: number;
  alone: boolean;
  draw: (cx: number, y: number) => void;
}
/** A panel and all that hangs from it, its middle at 0 and its top edge at 0. */
export interface PanelTree {
  w: number;
  h: number;
  /** Where each cable reaches its top edge; one that goes past it, beside. */
  feeds: Map<string, { x: number; look: Look }>;
  draw: (cx: number, y: number) => void;
}

const PANELH = 96, CELL = { w: 44, h: 28, y: 34, step: 54 };
/** Free positions in a row are one cell in a large panel, past so many. */
const FOLD = { from: 24, run: 5 };

/** The cells of a panel, `x` their middle from the first one's left. */
function cellsOf(positions: number, used: Set<number>) {
  const cells: { from: number; to: number; x: number; w: number }[] = [];
  let x = 0;
  for (let p = 1; p <= positions; ) {
    let to = p;
    while (!used.has(p) && to < positions && !used.has(to + 1)) to++;
    const fold = positions > FOLD.from && !used.has(p) && to - p >= FOLD.run;
    if (!fold) to = p;
    const w = fold ? CELL.step * 2 - 10 : CELL.w;
    cells.push({ from: p, to, x: x + w / 2, w });
    x += w + 10;
    p = to + 1;
  }
  return { cells, w: x };
}

export function panelTree(d: Drawing, devices: Map<string, InLineDevice>, id: string, leaves: Leaf[], depth: number, layout: CablingLayout, labels: (() => void)[]): PanelTree {
  const dev = devices.get(id)!;
  const stopAt = (r: Run) => (r.stops[depth]?.id === id ? r.stops[depth].position : null);
  const used = new Set([...dev.used, ...leaves.flatMap((l) => l.runs.flatMap((r) => stopAt(r) ?? []))]);
  const note = i18n.t("infrastructure:cabling.patchPanel", { used: used.size, total: dev.positions });
  const head = Math.max(190, textW(dev.name, 28), textW(note, 14)) + 40;
  const { cells, w: cellsW } = cellsOf(dev.positions, used);
  const W = head + cellsW + 10;
  const cellAt = new Map(cells.map((c) => [c.from, c]));
  const posX = (p: number) => -W / 2 + head + (cellAt.get(p)?.x ?? 0);

  // ---- what hangs from it: a box, or another panel with its own ------------
  interface Item extends FanBox { leaf: Leaf | null; sub: PanelTree | null; px: number }
  const none = { x: 0, dy: 0, lane: null };
  const items: Item[] = [];
  const under = new Map<string, Leaf[]>();
  for (const leaf of leaves) {
    const next = leaf.runs[0].stops[depth + 1];
    if (next) {
      under.set(next.id, [...(under.get(next.id) ?? []), leaf]);
      continue;
    }
    const w = Math.max(leaf.w, ...leaf.tags.map(tagW));
    items.push({ ...none, leaf, sub: null, px: posX(stopAt(leaf.runs[0])!), size: leaf.size, w, claim: w, h: leaf.size.h + leaf.tags.length * TAGH, extra: leaf.extra, alone: leaf.alone, spare: leaf.runs.length - 1 });
  }
  for (const [next, list] of under) {
    const sub = panelTree(d, devices, next, list, depth + 1, layout, labels);
    const at = list.map((l) => posX(stopAt(l.runs[0])!));
    items.push({ ...none, leaf: null, sub, px: at.reduce((t, x) => t + x, 0) / at.length, size: { w: sub.w, h: PANELH }, w: sub.w, claim: sub.w, h: PANELH, extra: sub.h - PANELH, alone: true, spare: 0 });
  }
  items.sort((a, b) => a.px - b.px);
  const inside = [...new Set(leaves.flatMap((l) => l.runs.flatMap((r) => stopAt(r) ?? [])))].map(posX);
  const stacks = stackFan(items, layout, W), room = Math.max(W, fanW(stacks)) / 2;
  if (items.length) placeFan(stacks, (b) => b.px, inside, -room, room);
  const mid = (b: Item) => b.x + b.w / 2;
  // a panel under this one: its positions stand between the ones above
  for (const b of items) {
    if (b.sub) b.x += clearShift([...b.sub.feeds.values()].map((f) => mid(b) + f.x), inside);
  }

  // ---- the cables below it -------------------------------------------------
  interface Below extends TurnedWire { b: Item; run: Run | null; k: number; look: Look; stop: boolean }
  const wires: Below[] = [];
  const feeds: PanelTree["feeds"] = new Map();
  const firsts = items.filter((b) => b.leaf).map((b) => ({ px: b.px, hx: b.lane?.x ?? mid(b), b }));
  fanLevels(firsts).forEach((level, i) => {
    const run = firsts[i].b.leaf!.runs[0];
    wires.push({ ...firsts[i], level, run, k: 0, look: run.look, stop: true });
    feeds.set(run.key, { x: firsts[i].px, look: run.look });
  });
  // the ones that don't come through this panel go past it, on the nearer side
  const past = { left: 0, right: 0 };
  const more = (key: string, position: number | null, hx: number, w: Omit<Below, "px" | "hx" | "level" | "stop">) => {
    const px = position != null ? posX(position) : hx < 0 ? -W / 2 - 24 - 14 * past.left++ : W / 2 + 24 + 14 * past.right++;
    feeds.set(key, { x: px, look: w.look });
    wires.push({ ...w, px, hx, stop: position != null, level: levelAmong(wires, { px, hx }, []) });
  };
  const runOf = new Map(leaves.flatMap((l) => l.runs.map((r) => [r.key, r])));
  for (const b of items) {
    if (b.sub) for (const [key, f] of [...b.sub.feeds].sort((p, q) => p[1].x - q[1].x)) more(key, stopAt(runOf.get(key)!), mid(b) + f.x, { b, run: null, k: 0, look: f.look });
    else b.leaf!.runs.slice(1).forEach((r, i) => more(r.key, stopAt(r), b.lane?.more[i] ?? mid(b) + pastTags(b.leaf!.tags, b, i + 1), { b, run: r, k: i + 1, look: r.look }));
  }
  const deep = wires.length ? Math.max(48, levelsH(wires.map((w) => w.level))) : 0;
  const reach = Math.max(W / 2, room, ...items.flatMap((b) => [-b.x, b.x + b.w]), ...wires.map((w) => Math.abs(w.px) + 10));

  return {
    w: 2 * reach,
    h: PANELH + deep + Math.max(0, ...items.map((b) => b.dy + b.h + b.extra)),
    feeds,
    draw: (cx, y) => {
      const edge = y + PANELH + deep;
      for (const w of wires) {
        const { b } = w, x = cx + w.hx, p = cx + w.px, near = edge + b.dy, turn = y + PANELH + levelY(w.level);
        const look = w.look;
        const tags = b.leaf?.tags ?? [], top = near + tags.length * TAGH, left = b.lane ? cx + mid(b) - b.size.w / 2 : null;
        const tagged = tags.length && !w.k ? throughTags(tags, x, near, 1, left) : null;
        let end: [number, number][] = [[x, b.leaf ? top : near]];
        if (tagged) end = tagged.end;
        else if (left != null) {
          const first = Math.min(32, b.size.h / 2), at = top + first + w.k * Math.min(9, (b.size.h - first - 6) / Math.max(1, b.spare));
          end = [[x, at], [left, at]];
        }
        d.line([[p, y], ...(Math.abs(p - x) < 1 ? [] : ([[p, turn], [x, turn]] as [number, number][])), ...end], look);
        tagged?.draw(d, labels, look);
      }
      d.rect({ x: cx - W / 2, y, width: W, height: PANELH, strokeColor: COL.inLine, backgroundColor: COL.inLineBg, strokeWidth: 2 });
      d.text({ x: cx - W / 2 + 18, y: y + 14, text: dev.name, size: 28, link: `/in-line-devices/${dev.id}` });
      d.text({ x: cx - W / 2 + 18, y: y + 54, text: note, size: 14, color: COL.mute });
      // a cable is seen going into its position and out of it
      for (const w of wires) {
        if (w.stop) d.line([[cx + w.px, y], [cx + w.px, y + PANELH]], w.look);
      }
      for (const c of cells) {
        const on = used.has(c.from), text = c.to > c.from ? `${c.from}–${c.to}` : String(c.from);
        d.rect({ x: cx - W / 2 + head + c.x - c.w / 2, y: y + CELL.y, width: c.w, height: CELL.h, strokeColor: on ? COL.ink : COL.mute, backgroundColor: on ? COL.inLineUsed : COL.white });
        d.label(cx - W / 2 + head + c.x, y + CELL.y + 6, text, { size: 13, color: on ? COL.ink : COL.mute });
      }
      for (const b of items) {
        if (b.sub) b.sub.draw(cx + mid(b), edge + b.dy);
        else b.leaf!.draw(cx + mid(b), edge + b.dy + b.leaf!.tags.length * TAGH);
      }
    },
  };
}

/** The smallest step aside that keeps each of `xs` clear of the `others`: two
 *  cables that run down side by side read as one. */
export function clearShift(xs: number[], others: number[], wanted = 12): number {
  const clear = (o: number) => Math.min(wanted, ...xs.flatMap((x) => others.map((v) => Math.abs(x + o - v))));
  return Array.from({ length: 55 }, (_, i) => i - 27).sort((a, b) => clear(b) - clear(a) || Math.abs(a) - Math.abs(b))[0];
}

/** The level each cable from the switches turns on, on its way to the panels:
 *  the ones that go the same way side by side, in an order that crosses none
 *  of them more than it must. */
export function dropLevels(ws: { px: number; hx: number }[]): number[] {
  const levels = ws.map(() => -1);
  const lo = (i: number) => Math.min(ws[i].px, ws[i].hx) - 12, hi = (i: number) => Math.max(ws[i].px, ws[i].hx) + 12;
  const over = (i: number, j: number) => lo(i) < hi(j) && hi(i) > lo(j);
  const turning = ws.map((_, i) => i).filter((i) => Math.abs(ws[i].px - ws[i].hx) >= 1);
  const right = turning.filter((i) => ws[i].hx > ws[i].px).sort((a, b) => ws[b].px - ws[a].px);
  const left = turning.filter((i) => ws[i].hx < ws[i].px).sort((a, b) => ws[a].px - ws[b].px);
  const done: number[] = [];
  for (const side of [right, left]) {
    for (const i of side) {
      const met = done.filter((j) => over(i, j));
      let level = Math.max(-1, ...met.filter((j) => side.includes(j)).map((j) => levels[j])) + 1;
      while (met.some((j) => levels[j] === level)) level++;
      levels[i] = level;
      done.push(i);
    }
  }
  return levels;
}
