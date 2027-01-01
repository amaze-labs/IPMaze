/**
 * Excalidraw element factory for the Infrastructure views. Every view builds
 * a read-only scene from the inventory with these helpers, in the sketch
 * style (roughness 1) and the font the page asks for, authored in LIGHT
 * colours, as `#rrggbb`: the dark canvas and the dark exports invert them
 * (`dark.ts`), so light tones render dark there — the same scene serves both
 * themes and both exports.
 */

import type { ApplianceKind, HostKind } from "@/api/schemas";
import i18n from "@/i18n";

export type El = Record<string, unknown> & { id: string; type: string; x: number; y: number; width: number; height: number };

export const COL = {
  ink: "#1e1e2e",
  mute: "#6b7280",
  hair: "#d4d4d8",
  appl: "#f97316",
  applBg: "#ffedd5",
  phys: "#16a34a",
  physBg: "#dcfce7",
  vm: "#2563eb",
  vmBg: "#dbeafe",
  lag: "#0891b2",
  // a port's marks, as the appliance page draws them (FrontPanel)
  hostPort: "#86efac",
  off: "#e5e7eb", // a port turned off on the device
  wan: "#dc2626",
  poe: "#f59e0b",
  net: "#4f46e5",
  lit: "#8b5cf6",
  // what sits in the middle of a connection (#749)
  inLine: "#475569",
  inLineBg: "#e2e8f0",
  inLineUsed: "#94a3b8",
  paper: "#fafafa",
  white: "#ffffff",
};

/** One categorical colour per VLAN (stable: the VLAN id picks it). No grey
 *  in it: grey (`COL.mute`) is "no VLAN", and the legend (#216) set the two
 *  side by side. */
const VLAN_PALETTE = ["#e11d48", "#ea580c", "#ca8a04", "#16a34a", "#0d9488", "#0284c7", "#4f46e5", "#9333ea", "#db2777", "#65a30d", "#a16207", "#0f766e"];
export const vlanColor = (vlan: number | null | undefined) =>
  vlan == null ? COL.mute : VLAN_PALETTE[Math.abs(Math.floor(vlan / 10) + vlan) % VLAN_PALETTE.length];

/** One categorical colour per cable of a path (#237), shared by the wire,
 *  its label line and the port at each end. Kept clear of the marks that
 *  already mean something here: violet (a lit port), cyan (a LAG), orange
 *  (an appliance), grey (muted). */
const CABLE_PALETTE = ["#2563eb", "#e11d48", "#16a34a", "#ca8a04", "#db2777", "#65a30d", "#92400e", "#1e3a8a"];
export const cableColor = (n: number) => CABLE_PALETTE[n % CABLE_PALETTE.length];

/** An appliance's / a host's kind as the drawings print it. */
export const applianceKindLabel = (k: ApplianceKind) => i18n.t(`infrastructure:scene.applianceKind.${k}`);
export const hostKindLabel = (k: HostKind) => i18n.t(`infrastructure:scene.hostKind.${k}`);

export const LOGO_FILE_ID = "ipmaze-logo";
/** Where an exported drawing says it came from (#221). */
const PROJECT_URL = "https://github.com/amaze-labs/IPMaze";

/** The signature of every Infrastructure output (#221, #266): a drawing's
 *  header and the printed IP sheet's footer. No version → no version. */
export const madeWith = (version: string | null) => {
  const url = PROJECT_URL.replace(/^https:\/\//, "");
  return version ? i18n.t("infrastructure:scene.madeWith", { version, url }) : i18n.t("infrastructure:scene.madeWithNoVersion", { url });
};

/** The fonts a drawing can be set in (#669), all shipped with Excalidraw. The
 *  ones offered here are precached for offline (`CANVAS_FONTS`, vite.config.ts). */
export const DRAWING_FONTS = ["hand", "sans", "mono"] as const;
export type DrawingFont = (typeof DRAWING_FONTS)[number];
/** Excalidraw's own ids (its `FONT_FAMILY`): Excalifont, Nunito, Cascadia. */
const FONT_ID: Record<DrawingFont, number> = { hand: 5, sans: 6, mono: 3 };
/** The font of the scene being built, set by `new Drawing`: a scene is built
 *  in one go, and every box is measured on the way. */
let font: DrawingFont = "hand";

/** Nunito's advances, in 1/100 em, from the space to `~`. */
const NUNITO = [
  26, 23, 40, 60, 60, 93, 70, 23, 33, 33, 45, 60, 23, 43, 23, 29, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 23, 23, 60, 60, 60, 45,
  95, 73, 68, 68, 75, 59, 55, 73, 76, 26, 33, 63, 55, 86, 74, 77, 64, 77, 67, 62, 61, 73, 69, 110, 66, 60, 59, 32, 29, 32, 60, 50,
  36, 53, 59, 46, 59, 53, 34, 59, 57, 24, 24, 51, 30, 86, 57, 56, 59, 59, 36, 48, 36, 56, 52, 84, 53, 52, 47, 36, 27, 36, 60,
];
/** Nunito's advances for Russian, from `А` (U+0410) to `я`. */
const NUNITO_CYRILLIC = [
  73, 66, 68, 55, 78, 59, 98, 64, 74, 74, 65, 74, 86, 76, 77, 76, 64, 68, 61, 65, 85, 66, 80, 68, 106, 109, 79, 86, 66, 68, 102, 67,
  54, 57, 55, 44, 60, 55, 79, 50, 59, 59, 53, 58, 66, 59, 57, 59, 60, 48, 45, 53, 80, 54, 60, 56, 81, 83, 62, 74, 54, 50, 78, 54,
];
const nunito = (ch: string) =>
  ch === "·" ? 23
  : ch === "Ё" ? 59
  : ch === "ё" ? 55
  : (NUNITO[ch.charCodeAt(0) - 32] ?? NUNITO_CYRILLIC[ch.charCodeAt(0) - 0x410] ?? (ch <= "\u024f" ? 75 : 100));
const CYRILLIC = /[\u0400-\u04ff]/;
/** CJK characters, kana and full-width punctuation: no drawing font has them,
 *  and the system font that draws them does it 1 em wide. */
export const WIDE = /[\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3ffff}]/u;
/** One character's advance in em. Excalifont's is estimated per class, rounded
 *  up from the measured ones (lowercase ~0.52, digits ~0.61, uppercase ~0.69
 *  up to 0.79 for W, symbols such as · — → ⇄ ~0.81): a flat 0.6 undersized
 *  all-caps names and the symbols. Cyrillic is a little wider than Latin
 *  (lowercase ~0.56, uppercase ~0.68, up to 0.88). The other two are the fonts' real ones; a
 *  symbol they lack comes from another font, up to 1 em wide. */
const ADVANCE: Record<DrawingFont, (ch: string) => number> = {
  hand: (ch) =>
    WIDE.test(ch) ? 1.05
    : CYRILLIC.test(ch) ? (ch === ch.toUpperCase() ? 0.8 : 0.65)
    : ch > "\u007f" ? 0.85
    : ch >= "A" && ch <= "Z" ? 0.75
    : 0.6,
  sans: (ch) => nunito(ch) / 100,
  mono: (ch) => (ch <= "\u024f" || CYRILLIC.test(ch) || "—→…№".includes(ch) ? 0.586 : 1),
};
const ems = (text: string) => [...text].reduce((em, ch) => em + ADVANCE[font](ch), 0);

/**
 * Width of a one-line text in the drawing's font, a little generous: boxes are
 * sized from it so a name is never cut or spills out of its box. The real
 * advances get a margin for it: a small text is drawn with each one rounded
 * to the pixel, and Excalidraw cuts a text at its width.
 */
export const textW = (text: string, size: number) => Math.ceil(ems(text) * (font === "hand" ? 1 : 1.05) * size);

/** Said after a cable's name when one end holds the other back (#726). */
export const limitSub = (limit: string | null) => (limit ? ` · ${i18n.t("common:linkSpeed.max", { speed: limit })}` : "");

/** Where the next text goes when it follows `text` on the same line: `textW`
 *  minus what it overcounts (in Excalifont ~0.3 em on spaces and commas), or
 *  the pieces drift apart. */
export const advance = (text: string, size: number) =>
  font === "hand" ? textW(text, size) - (text.match(/[ ,]/g)?.length ?? 0) * 0.3 * size : ems(text) * 1.02 * size;

/**
 * A cloud's outline in `w` × `h` at (x, y) (#360): an ellipse with eight
 * bumps, the dips between them pointing in. Closed, so Excalidraw fills it.
 */
function cloudOutline(x: number, y: number, w: number, h: number): [number, number][] {
  const K = 0.16, N = 96;
  const a = w / 2 / (1 + K), b = h / 2 / (1 + K), cx = x + w / 2, cy = y + h / 2;
  const pts: [number, number][] = [];
  for (let i = 0; i <= N; i++) {
    const t = Math.PI + (2 * Math.PI * i) / N;
    const m = 1 + K * Math.abs(Math.sin(4 * t + Math.PI / 8));
    pts.push([cx + a * m * Math.cos(t), cy + b * m * Math.sin(t)]);
  }
  pts[N] = pts[0];
  return pts;
}

/**
 * The small text of a cloud, from `top` down: wrapped, and set smaller when
 * that isn't enough, until every line is inside the outline `pts`, centred on
 * `cx`. Never cut. It breaks after a "·", inside a part only when the part is
 * too long for a line; a count (`+1`) stays with its address.
 */
function cloudText(pts: [number, number][], cx: number, top: number, text: string): { text: string; size: number } {
  const parts = text.replace(/ · /g, " ·\n").split("\n");
  const bottom = Math.max(...pts.map((p) => p[1]));
  for (let size = 14; ; size -= 0.5) {
    const h = size * 1.25, lines: string[] = [];
    const fits = (line: string, n: number) => {
      const y = top + n * h;
      const beside = pts.filter((p) => p[1] >= y - 4 && p[1] <= y + h + 4).map((p) => Math.abs(p[0] - cx));
      return y + h < bottom && textW(line, size) <= 2 * Math.min(...beside);
    };
    const add = (piece: string) => {
      const longer = `${lines[lines.length - 1]} ${piece}`;
      if (lines.length && fits(longer, lines.length - 1)) lines[lines.length - 1] = longer;
      else lines.push(piece);
    };
    for (const part of parts) {
      if (fits(part, lines.length)) add(part);
      else part.split(/ (?!·|\+\d+(?: |$))/).forEach(add);
    }
    const shown = lines.map((l) => l.replace(/ ·$/, ""));
    if (size <= 1 || shown.every(fits)) return { text: shown.join("\n"), size };
  }
}

type Side = "left" | "right" | "top" | "bottom";
export type Rect = { x: number; y: number; w: number; h: number };
/** A cloud's place outside a frame, and where its wire turned to reach it:
 *  along the side at `at`, from `lo` to `hi`, for the wire that came at `from`. */
type CloudSpot = Rect & { turn?: { side: Side; at: number; lo: number; hi: number; from: number } };
type Cloud = { els: El[]; attach: [number, number]; wired: boolean; toward?: Side; exit?: Side; wire?: Partial<El> };

export class Drawing {
  els: El[] = [];
  private seq = 0;
  /** `version`: the app's `APP_VERSION`, put in the signature; null hides it. */
  constructor(private prefix = "x", private version: string | null = null, face: DrawingFont = "hand") {
    font = face;
  }

  private base(kind: string) {
    this.seq += 1;
    return {
      id: `${this.prefix}-${kind}-${this.seq}`,
      angle: 0,
      opacity: 100,
      roughness: 1,
      strokeStyle: "solid",
      version: 1,
      versionNonce: this.seq,
      seed: this.seq,
      isDeleted: false,
      groupIds: [],
      frameId: null,
      locked: true,
      link: null,
      updated: 1,
      boundElements: [],
    };
  }

  rect(o: Partial<El> & { x: number; y: number; width: number; height: number }): El {
    const e = { ...this.base("r"), type: "rectangle", fillStyle: "solid", strokeWidth: 1, strokeColor: COL.ink, backgroundColor: COL.white, roundness: { type: 3 }, ...o } as El;
    this.els.push(e);
    return e;
  }

  ellipse(o: Partial<El> & { x: number; y: number; width: number; height: number }): El {
    const e = { ...this.base("e"), type: "ellipse", fillStyle: "solid", strokeWidth: 1, strokeColor: COL.ink, backgroundColor: COL.white, roundness: null, ...o } as El;
    this.els.push(e);
    return e;
  }

  text(o: { x: number; y: number; text: string; size?: number; color?: string; link?: string | null; opacity?: number }): El {
    const size = o.size ?? 16;
    const lines = o.text.split("\n");
    const e = {
      ...this.base("t"),
      type: "text",
      x: o.x,
      y: o.y,
      text: o.text,
      originalText: o.text,
      fontSize: size,
      fontFamily: FONT_ID[font],
      textAlign: "left",
      verticalAlign: "top",
      strokeColor: o.color ?? COL.ink,
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 1,
      containerId: null,
      lineHeight: 1.25,
      autoResize: true,
      width: Math.max(...lines.map((l) => textW(l, size))),
      height: Math.ceil(size * 1.25 * lines.length),
      // Not Excalidraw's own `link` (it puts an icon on every element):
      // InfraCanvas opens `customData.href` on a click.
      customData: o.link ? { href: o.link } : undefined,
      opacity: o.opacity ?? 100,
    } as El;
    this.els.push(e);
    return e;
  }

  /** The "Made with IPMaze" line under a scene's title (#221): a scene
   *  element, so every export carries it; the URL is readable in a static
   *  export and opens through `customData.href` in the canvas. */
  sign(x: number, y: number, size: number): El {
    return this.text({ x, y, text: madeWith(this.version), size, color: COL.mute, link: PROJECT_URL });
  }

  /** A text centred on x. */
  label(x: number, y: number, text: string, o: { size?: number; color?: string } = {}): El {
    const e = this.text({ x, y, text, size: o.size ?? 16, color: o.color ?? COL.mute });
    e.x -= e.width / 2;
    return e;
  }

  line(pts: [number, number][], o: Partial<El> = {}): El {
    const [x0, y0] = pts[0];
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const e = {
      ...this.base("l"),
      type: "line",
      x: x0,
      y: y0,
      width: Math.max(...xs) - Math.min(...xs) || 1,
      height: Math.max(...ys) - Math.min(...ys) || 1,
      points: pts.map(([x, y]) => [x - x0, y - y0]),
      strokeColor: COL.ink,
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 2,
      // ruled, not sketched like the boxes: a long cable by hand looks slanted (#698)
      roughness: 0,
      roundness: null,
      startBinding: null,
      endBinding: null,
      startArrowhead: null,
      endArrowhead: null,
      ...o,
    } as El;
    this.els.push(e);
    return e;
  }

  /** An image file of the scene: the logo, or a device icon (`icons.ts`). */
  image(x: number, y: number, size: number, fileId: string = LOGO_FILE_ID): El {
    const e = { ...this.base("i"), type: "image", x, y, width: size, height: size, fileId, status: "saved", scale: [1, 1], crop: null, strokeColor: "transparent", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 1, roundness: { type: 3 } } as El;
    this.els.push(e);
    return e;
  }

  /** Every cloud drawn so far (#360): its elements (the shape first, then
   *  its labels and whatever `withCloud` adds), the point its wire reaches,
   *  as an offset from the shape, so it follows every move, and the way the
   *  wire is heading there (#368). */
  clouds: Cloud[] = [];
  /** Where clouds were moved out to, so two never land on each other. */
  cloudSpots: CloudSpot[] = [];

  /**
   * The Internet, a cloud `w` × `h` centred on `cx` with its top at `y`.
   * `attach` is where its wire reaches it (default: the middle of its
   * bottom edge), in scene coordinates; `toward` the way the wire is heading
   * there, which `moveCloudOut` keeps (#368); `exit` the side of the frame it
   * must leave by, when the layout keeps the way clear on that one only;
   * `wire` how that wire is drawn, so the piece `moveCloudOut` adds is drawn
   * like it.
   */
  cloud(
    cx: number,
    y: number,
    sub?: string,
    o: { w?: number; h?: number; size?: number; attach?: [number, number]; wired?: boolean; toward?: Side; exit?: Side; title?: string; faint?: boolean; wire?: Partial<El> } = {},
  ): El {
    const w = o.w ?? 280, h = o.h ?? 104;
    // A recorded line (#361) reads its own name (`Fibre`, `Cellular ·
    // failover`) instead of "Internet"; a failover one is drawn faint.
    const opacity = o.faint ? 55 : 100;
    const outline = cloudOutline(cx - w / 2, y, w, h);
    const e = this.line(outline, {
      roughness: 1,
      strokeColor: COL.mute,
      backgroundColor: "#f4f4f5",
      fillStyle: "hachure",
      strokeStyle: "dashed",
      strokeWidth: 1,
      polygon: true,
      opacity,
    } as Partial<El>);
    const size = o.size ?? 26;
    const title = o.title ?? i18n.t("infrastructure:scene.internet");
    // a long name set smaller, clear of the outline and of a wire at the side
    // (`textW` leaves that room by itself in Excalifont, which it overcounts)
    const room = (w - 40) * (font === "hand" ? 1 : 0.86);
    const tsize = Math.min(size, Math.max(14, (size * room) / textW(title, size)));
    const els = [e, this.label(cx, y + h / 2 - (sub ? tsize * 0.95 : tsize * 0.65), title, { size: tsize, color: COL.mute })];
    if (sub) {
      const small = cloudText(outline, cx, y + h / 2 + 6, sub);
      els.push(this.label(cx, y + h / 2 + 6, small.text, { size: small.size }));
    }
    // `textW` is generous: from the left, a text would sit off the middle
    for (const x of els) Object.assign(x, { opacity }, x.type === "text" && { textAlign: "center" });
    const [ax, ay] = o.attach ?? [cx, y + h];
    // from the outline's own box, a little inside `w` × `h`: the wire goes on
    // straight when the cloud moves
    const box = this.boxOf(e);
    this.clouds.push({ els, attach: [ax - box.x, ay - box.y], wired: o.wired ?? true, toward: o.toward, exit: o.exit, wire: o.wire });
    return e;
  }

  /** Makes `el` part of the last cloud: it moves with it (its WAN tags). */
  withCloud(el: El) {
    this.clouds[this.clouds.length - 1]?.els.push(el);
  }

  /** All a cloud takes, its labels too, with its shape at `spot` (else where
   *  it is). */
  cloudRoom(c: Cloud, spot?: Rect): Rect {
    const all = c.els.map((e) => this.boxOf(e)), shape = all[0];
    const x = Math.min(...all.map((r) => r.x)), y = Math.min(...all.map((r) => r.y));
    return {
      x: x + (spot ? spot.x - shape.x : 0),
      y: y + (spot ? spot.y - shape.y : 0),
      w: Math.max(...all.map((r) => r.x + r.w)) - x,
      h: Math.max(...all.map((r) => r.y + r.h)) - y,
    };
  }

  /**
   * Moves a cloud out of a frame (#360): to the side of `box` its wire leaves
   * from (or `side`), `gap` beyond the edge, with a dashed line from where
   * its wire ended to the cloud (when it has one: `wired`), drawn like the
   * wire (`wire`).
   *
   * The wire never turns back on itself (#368): one heading up or down goes
   * on out of that side — a turn sideways would cross the neighbouring
   * columns —, one heading left or right goes out of the nearest side but
   * the one behind it. Without a heading, the nearest side. A cloud with an
   * `exit` leaves by that one. A wire leaving
   * through the top or the bottom steps aside, past their right end, round
   * what it would cross in `avoid` (the frame's title and subtitle). `beside`
   * is what stands around the box: the other sites, the meshes' drops.
   *
   * A cloud drawn beside the point its wire reaches (one of several on one
   * wire, #598) keeps that place, the wire branching just outside the frame.
   */
  moveCloudOut(c: Cloud, box: Rect, gap = 70, side?: Side, wire: Partial<El> = { strokeStyle: "dashed", strokeColor: COL.mute, strokeWidth: 1 }, avoid: Rect[] = [], beside: Rect[] = []): [number, number][] {
    const shape = this.boxOf(c.els[0]);
    const { path, spot } = this.cloudWay(c, box, this.cloudSpots, gap, side, avoid, beside);
    const to = path[path.length - 1];
    for (const e of c.els) {
      e.x += spot.x - shape.x;
      e.y += spot.y - shape.y;
    }
    c.attach = [to[0] - spot.x, to[1] - spot.y];
    if (c.wired) this.line(path, c.wire ?? wire);
    return c.wired ? path : [];
  }

  /** The way `moveCloudOut` takes a cloud: the side, its wire's points and
   *  the cloud's place, which it adds to `spots`. Moves and draws nothing, so
   *  a layout can ask first what would be in the way. */
  cloudWay(c: Cloud, box: Rect, spots: CloudSpot[], gap = 70, side?: Side, avoid: Rect[] = [], beside: Rect[] = []): { side: Side; path: [number, number][]; spot: Rect } {
    const shape = this.boxOf(c.els[0]);
    const P: [number, number] = [shape.x + c.attach[0], shape.y + c.attach[1]];
    const dist = { left: P[0] - box.x, right: box.x + box.w - P[0], top: P[1] - box.y, bottom: box.y + box.h - P[1] };
    const back = { left: "right", right: "left", top: "bottom", bottom: "top" } as const;
    const s: Side =
      side ??
      c.exit ??
      (c.toward === "top" || c.toward === "bottom"
        ? c.toward
        : (Object.entries(dist) as [Side, number][]).filter(([k]) => !c.toward || k !== back[c.toward]).sort((a, b) => a[1] - b[1])[0][0]);
    // where the edge of the cloud that faces the box goes
    const to: [number, number] =
      s === "left" ? [box.x - gap, P[1]]
      : s === "right" ? [box.x + box.w + gap, P[1]]
      : s === "top" ? [P[0], box.y - gap]
      : [P[0], box.y + box.h + gap];
    const path: [number, number][] = [P];
    let lean = c.toward === s && (s === "top" || s === "bottom") ? shape.x + shape.w / 2 - P[0] : 0;
    if (s === "top" || s === "bottom") {
      const M = 30, y0 = Math.min(P[1], to[1]), y1 = Math.max(P[1], to[1]);
      const hit = (x: number) => avoid.filter((r) => x > r.x - M && x < r.x + r.w + M && r.y < y1 && r.y + r.h > y0);
      let h = hit(to[0]);
      if (h.length) {
        const yj = s === "top" ? Math.max(...h.map((r) => r.y + r.h)) + M : Math.min(...h.map((r) => r.y)) - M;
        while (h.length) {
          to[0] = Math.max(...h.map((r) => r.x + r.w)) + M;
          h = hit(to[0]);
        }
        path.push([P[0], yj], [to[0], yj]);
        lean = 0; // side by side from there on
      }
    }
    // Never on a cloud already moved out (#361: a router with two lines
    // sends both out of one side): the next spot along that side, the wire
    // turning just outside the frame to reach it.
    const W = shape.w, H = shape.h;
    const rectAt = (): Rect =>
      s === "top" ? { x: to[0] - W / 2, y: to[1] - H, w: W, h: H }
      : s === "bottom" ? { x: to[0] - W / 2, y: to[1], w: W, h: H }
      : s === "left" ? { x: to[0] - W, y: to[1] - H / 2, w: W, h: H }
      : { x: to[0], y: to[1] - H / 2, w: W, h: H };
    const overlaps = (r: Rect, q: Rect) => r.x < q.x + q.w && q.x < r.x + r.w && r.y < q.y + q.h && q.y < r.y + r.h;
    const before: [number, number] = [to[0], to[1]];
    to[0] += lean;
    const free = () => !spots.some((r) => overlaps(r, rectAt()));
    const wanted = to[0];
    while (!free()) {
      if (s === "top" || s === "bottom") to[0] += W + 40;
      // on the right, room for a label under one and over the next
      else to[1] += H + (c.exit === "right" ? 46 : 30);
    }
    // so far along that it would stand on something `beside` the box: at the
    // left of the others, when there is room
    const clash = () => beside.some((r) => overlaps(r, rectAt()));
    if ((s === "top" || s === "bottom") && to[0] !== wanted && clash()) {
      const past = to[0];
      to[0] = wanted;
      while ((!free() || clash()) && to[0] > box.x) to[0] -= 20;
      if (!free() || clash()) to[0] = past;
    }
    const spot: CloudSpot = rectAt();
    spots.push(spot);
    if (to[0] !== before[0] || to[1] !== before[1]) {
      const last = path[path.length - 1];
      const level = s === "top" || s === "bottom", k = level ? 0 : 1;
      const [lo, hi] = [Math.min(last[k], to[k]), Math.max(last[k], to[k])];
      // halfway out, or nearer the frame when another wire turns there: two
      // on each other would read as one (#698). One wire's own branches do. The
      // last places run over the clouds' labels.
      const out = (o: number) => (s === "top" ? box.y - o : s === "bottom" ? box.y + box.h + o : s === "left" ? box.x - o : box.x + box.w + o);
      const alone = (at: number) => !spots.some(({ turn: q }) => q && q.side === s && Math.abs(q.at - at) < 7 && q.lo < hi && q.hi > lo && Math.abs(q.from - last[k]) > 1);
      const at = [0.5, 0.36, 0.22, 0.1, 0.61, 0.78, 0.9].map((f) => out(gap * f)).find(alone) ?? out(gap / 2);
      spot.turn = { side: s, at, lo, hi, from: last[k] };
      path.push(...(level ? ([[last[0], at], [to[0], at]] as [number, number][]) : ([[at, last[1]], [at, to[1]]] as [number, number][])));
    }
    path.push(to);
    return { side: s, path, spot };
  }

  /** An element's box; a line's from its points (its x, y is its FIRST point). */
  boxOf(e: El) {
    const pts = (e as { points?: [number, number][] }).points;
    if (!pts?.length) return { x: e.x, y: e.y, w: e.width, h: e.height };
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    return { x: e.x + x0, y: e.y + y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0 };
  }

  /** Bounding box of the elements from index `from` on. */
  bbox(from = 0, skip?: Set<El>) {
    const mine = this.els.slice(from).filter((e) => !skip?.has(e)).map((e) => this.boxOf(e));
    if (mine.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
    const x0 = Math.min(...mine.map((b) => b.x)), y0 = Math.min(...mine.map((b) => b.y));
    const x1 = Math.max(...mine.map((b) => b.x + b.w)), y1 = Math.max(...mine.map((b) => b.y + b.h));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  /** The elements of the clouds drawn from cloud `from` on, to leave out of a frame. */
  cloudEls(from = 0): Set<El> {
    return new Set(this.clouds.slice(from).flatMap((c) => c.els));
  }

  /** Move every element from index `from` on by (dx, dy). */
  shift(from: number, dx: number, dy: number) {
    for (const e of this.els.slice(from)) {
      e.x += dx;
      e.y += dy;
    }
  }

  /** Put the last element under the ones drawn from `from` on (a frame). */
  sendBack(from: number) {
    this.els.splice(from, 0, this.els.pop()!);
  }
}
