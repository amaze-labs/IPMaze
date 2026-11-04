/**
 * Excalidraw element factory for the Infrastructure views. Every view builds
 * a read-only scene from the inventory with these helpers, in the sketch
 * style (roughness 1, Excalifont), authored in LIGHT colours: Excalidraw's
 * dark theme inverts the canvas, so light tones render dark there — the same
 * scene serves both themes and both exports.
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
  wan: "#dc2626",
  poe: "#f59e0b",
  net: "#4f46e5",
  lit: "#8b5cf6",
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
export const PROJECT_URL = "https://github.com/amaze-labs/IPMaze";

/** The signature of every Infrastructure output (#221, #266): a drawing's
 *  header and the printed IP sheet's footer. No version → no version. */
export const madeWith = (version: string | null) => {
  const url = PROJECT_URL.replace(/^https:\/\//, "");
  return version ? i18n.t("infrastructure:scene.madeWith", { version, url }) : i18n.t("infrastructure:scene.madeWithNoVersion", { url });
};

/** Width of a one-line text in Excalifont, a little generous: boxes are
 *  sized from it so a name is never cut or spills out of its box. */
/**
 * A text's width in Excalifont, estimated per character class from the
 * font's measured advances (per em: lowercase ~0.52, digits ~0.61,
 * uppercase ~0.69 up to 0.79 for W, symbols such as · — → ⇄ ~0.81), rounded
 * up so a box sized from it never cuts a name. A flat 0.6 undersized
 * all-caps names and the symbols.
 */
export const textW = (text: string, size: number) => {
  let em = 0;
  for (const ch of text) em += ch > "\u007f" ? 0.85 : ch >= "A" && ch <= "Z" ? 0.75 : 0.6;
  return Math.ceil(em * size);
};
const FONT = 5; // Excalifont

export class Drawing {
  els: El[] = [];
  private seq = 0;
  /** `version`: the app's `APP_VERSION`, put in the signature; null hides it. */
  constructor(private prefix = "x", private version: string | null = null) {}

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
      fontFamily: FONT,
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

  cloud(cx: number, y: number, sub?: string): El {
    const e = this.ellipse({ x: cx - 140, y, width: 280, height: 104, strokeColor: COL.mute, backgroundColor: "#f4f4f5", fillStyle: "hachure", strokeStyle: "dashed" });
    this.label(cx, y + 30, i18n.t("infrastructure:scene.internet"), { size: 26, color: COL.mute });
    if (sub) this.label(cx, y + 66, sub, { size: 14 });
    return e;
  }

  /** Bounding box of the elements from index `from` on. */
  bbox(from = 0) {
    const mine = this.els.slice(from);
    if (mine.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
    const x0 = Math.min(...mine.map((e) => e.x)), y0 = Math.min(...mine.map((e) => e.y));
    const x1 = Math.max(...mine.map((e) => e.x + e.width)), y1 = Math.max(...mine.map((e) => e.y + e.height));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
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
