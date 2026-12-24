/**
 * A scene in its dark colours (#619). Excalidraw 0.18 darkens a drawing with
 * a CSS filter over its two full-size canvases, which the browser runs again
 * on every frame: without a GPU a pan drops to a few frames a second. So the
 * filter is off (`globals.css`) and the canvas is handed colours that already
 * went through the same formula: it looks the same, and costs what the light
 * one does. Excalidraw does the same upstream since its #10578 and #12050:
 * once a release has them, this file and that rule can go.
 */

import type { El } from "./draw";

/** What `filter: invert(93%) hue-rotate(180deg)` makes of a `#rgb` or
 *  `#rrggbb` colour; anything else (`transparent`) stays as it is. */
export function darkColor(color: string): string {
  const hex = /^#(?:[\da-f]{3}|[\da-f]{6})$/i.exec(color)?.[0].slice(1);
  if (!hex) return color;
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  const [r, g, b] = [0, 2, 4].map((i) => 0.93 * 255 - 0.86 * parseInt(full.slice(i, i + 2), 16));
  // hue-rotate's matrix (Filter Effects spec) at 180°
  return (
    "#" +
    [-0.574 * r + 1.43 * g + 0.144 * b, 0.426 * r + 0.43 * g + 0.144 * b, 0.426 * r + 1.43 * g - 0.856 * b]
      .map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0"))
      .join("")
  );
}

/** The id of an image file's dark twin: both are in the scene's files. */
const darkFileId = (id: string) => `${id}-dark`;

/** An SVG file with its colours darkened, under its own id. */
export function darkFile(id: string, svg: string): { id: string; svg: string } {
  return { id: darkFileId(id), svg: svg.replace(/#[\da-f]{3,6}\b/gi, darkColor) };
}

/** The scene as the dark canvas draws it. */
export function darkElements(elements: El[]): El[] {
  return elements.map((e) => ({
    ...e,
    strokeColor: darkColor(e.strokeColor as string),
    backgroundColor: darkColor(e.backgroundColor as string),
    ...(typeof e.fileId === "string" && { fileId: darkFileId(e.fileId) }),
  }));
}

/** Drawn elements back in the light colours of `source`, the scene they came
 *  from: every export starts from light, and darkens itself when asked to. */
export function lightElements<T extends { id: string }>(drawn: readonly T[], source: El[]): T[] {
  const byId = new Map(source.map((e) => [e.id, e]));
  return drawn.map((e) => {
    const s = byId.get(e.id);
    if (!s) return e;
    const { strokeColor, backgroundColor } = s;
    return { ...e, strokeColor, backgroundColor, ...(s.fileId ? { fileId: s.fileId } : {}) };
  });
}
