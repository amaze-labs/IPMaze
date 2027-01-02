import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Excalidraw, exportToSvg, FONT_FAMILY, getCommonBounds, serializeAsJSON, viewportCoordsToSceneCoords } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";

import i18n, { locale } from "@/i18n";
import { LOGO_FILE_ID, type El } from "@/lib/infra/draw";
import { darkColor, darkElements, darkFile, lightElements } from "@/lib/infra/dark";
import { iconSvgs } from "@/lib/infra/icons";

// Fonts are self-hosted under /excalidraw/ (scripts/copy-excalidraw-fonts.mjs).
(window as unknown as { EXCALIDRAW_ASSET_PATH: string }).EXCALIDRAW_ASSET_PATH = "/excalidraw/";
// One redraw per frame, however many wheel events land in it (#619).
(window as unknown as { EXCALIDRAW_THROTTLE_RENDER: boolean }).EXCALIDRAW_THROTTLE_RENDER = true;

const PAPER = "#ffffff";

export type ExportKind = "png-light" | "png-dark" | "svg-light" | "svg-dark" | "excalidraw";

const svgFile = (id: string, svg: string) => ({
  id,
  mimeType: "image/svg+xml",
  dataURL: `data:image/svg+xml;base64,${btoa(String.fromCharCode(...new TextEncoder().encode(svg)))}`,
  created: 1,
});

let sceneFiles: Promise<Record<string, unknown>> | null = null;
/** The scene's image files, each with its dark twin (`dark.ts`): the IPMaze
 *  logo (read once from /logo.svg) and the device icons of the logical view. */
function loadFiles() {
  sceneFiles ??= fetch("/logo.svg")
    .then((r) => r.text())
    .then((svg): Record<string, string> => ({ [LOGO_FILE_ID]: svg }))
    .catch(() => ({}))
    .then((logo) =>
      Object.fromEntries(
        Object.entries({ ...logo, ...iconSvgs() }).flatMap(([id, svg]) => {
          const dark = darkFile(id, svg);
          return [[id, svgFile(id, svg)], [dark.id, svgFile(dark.id, dark.svg)]];
        })
      )
    );
  return sceneFiles;
}

/**
 * A PNG rasterized from the SVG export. Not Excalidraw's exportToBlob: it
 * darkens its canvas with `ctx.filter`, which Chrome silently skips on a
 * large canvas, so the dark PNG of a big site came out fully transparent.
 * A canvas the browser refuses (too many pixels) is retried at half size.
 */
async function svgToPng(svg: SVGSVGElement): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    for (let k = Math.min(1, Math.sqrt(2.5e8 / (w * h))); k > 0.05; k /= 2) {
      const c = document.createElement("canvas");
      c.width = Math.floor(w * k);
      c.height = Math.floor(h * k);
      c.getContext("2d")?.drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/png"));
      if (blob) return blob;
    }
    throw new Error(i18n.t("infrastructure:canvas.pngTooLarge"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

const imageLoaded = (src: string) =>
  new Promise<void>((done) => {
    const img = new Image();
    img.onload = img.onerror = () => done();
    img.src = src;
  });

/** How long a drawing waits for its font before it is drawn without. */
const FONT_WAIT_MS = 1000;

/**
 * The font files the scene's text needs, loading; null when they are all here.
 * Excalidraw asks for them only as it draws, then throws every text away and
 * draws the scene again (#754). It declared them all when it was mounted: the
 * characters pick the files, and a font it didn't declare asks for none.
 */
function fontsFor(elements: El[]): Promise<unknown> | null {
  const chars = new Map<unknown, Set<string>>();
  for (const e of elements) {
    if (e.type !== "text") continue;
    const set = chars.get(e.fontFamily) ?? new Set<string>();
    chars.set(e.fontFamily, set);
    for (const c of String(e.text)) set.add(c);
  }
  const missing = Object.entries(FONT_FAMILY).flatMap(([name, id]) => {
    const text = [...(chars.get(id) ?? [])].join(""), font = `16px "${name}"`;
    return text && !document.fonts.check(font, text) ? [{ font, text }] : [];
  });
  if (!missing.length) return null;
  return Promise.race([
    Promise.all(missing.map((m) => document.fonts.load(m.font, m.text)))
      // `ready` comes once Excalidraw has been told, or it would redraw
      .then(() => document.fonts.ready)
      .catch(() => null),
    new Promise((done) => setTimeout(done, FONT_WAIT_MS)),
  ]);
}

/** How much of the canvas a drawing takes when it opens. */
const FILL = 0.95;
/** Excalidraw's own floor: nobody can zoom out further by hand. */
const MIN_ZOOM = 0.1;

/**
 * A read-only Excalidraw canvas for one Infrastructure scene: in the theme
 * the page asks for (the app's, or the viewer's canvas-only choice), fitted to the scene on every change, links on elements open the
 * app's own pages. `onReady` hands the parent an exporter (PNG / SVG in
 * light or dark, or the .excalidraw file).
 */
export default function InfraCanvas({
  elements,
  dark,
  fileName,
  onReady,
}: {
  elements: El[];
  dark: boolean;
  fileName: string;
  onReady: (exporter: (kind: ExportKind) => Promise<void>) => void;
}) {
  const navigate = useNavigate();
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [files, setFiles] = useState<Record<string, unknown> | null>(null);
  const box = useRef<HTMLDivElement>(null);
  /** The zoom that shows the whole drawing. */
  const whole = useRef(1);
  const fitted = useRef<El[] | null>(null);
  /** The image files already loaded once: Excalidraw draws them right away. */
  const loaded = useRef(new Set<string>());
  /** What the canvas shows, as text: Excalidraw writes in the elements it is given. */
  const shown = useRef("");
  /** The font the next drawing waits for. */
  const waiting = useRef<Promise<unknown> | null>(null);
  /** The scene the canvas holds, in its light colours, and its name: the
   *  page may already ask for the next one, which waits for its font. */
  const held = useRef<{ elements: El[]; fileName: string } | null>(null);
  useEffect(() => () => void (held.current = null), []);

  useEffect(() => {
    let live = true;
    void loadFiles().then((f) => live && setFiles(f));
    return () => {
      live = false;
    };
  }, []);

  // Excalidraw starts by declaring the whole page English. The browser picks
  // the shape of a Chinese or Japanese character by that attribute.
  useEffect(() => {
    if (api) document.documentElement.lang = locale();
  }, [api]);

  // Excalidraw loads `initialData` asynchronously after mount and then
  // REPLACES the scene with it. A scene pushed before that is wiped: an empty
  // canvas, fitted to nothing (the zoom ran to its maximum). So nothing is
  // pushed until it reports the end of that load (`isLoading` starts true).
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!api) return;
    if (!api.getAppState().isLoading) {
      setReady(true);
      return;
    }
    let off: (() => void) | null = null;
    off = api.onChange((_els, st) => {
      if (st.isLoading) return;
      off?.();
      off = null;
      setReady(true);
    });
    return () => off?.();
  }, [api]);

  // Fit the scene to the canvas. Excalidraw only knows its size once laid
  // out, so wait for a real width; refit when the container resizes. An
  // empty scene is never fitted: its bounds are nothing and the zoom would
  // run to its maximum.
  const fit = useCallback(() => {
    if (!api || !ready) return;
    const st = api.getAppState();
    if (st.width < 50 || st.height < 50) {
      setTimeout(fit, 120);
      return;
    }
    const shown = api.getSceneElements();
    if (!shown.length) return;
    // Not `scrollToContent`: it rounds the zoom DOWN to a step of 10% and
    // stops there, so a drawing that fits at 19% opened at 10%, and one that
    // needs less opened cut (#698).
    const [x1, y1, x2, y2] = getCommonBounds(shown);
    const value = Math.min(1, FILL * Math.min(st.width / (x2 - x1), st.height / (y2 - y1)));
    whole.current = value;
    api.updateScene({
      appState: {
        zoom: { value: value as typeof st.zoom.value },
        scrollX: st.width / 2 / value - (x1 + x2) / 2,
        scrollY: st.height / 2 / value - (y1 + y2) / 2,
      },
    });
  }, [api, ready]);

  // A large drawing opens under Excalidraw's floor, which takes any zoom by
  // hand back up to 10%, zooming OUT included. From there, zooming out shows
  // the whole drawing instead (#698): the wheel (a trackpad's pinch is one
  // too), the keyboard, two fingers, the minus button.
  const atFloor = useCallback(() => !!api && whole.current < MIN_ZOOM && api.getAppState().zoom.value <= MIN_ZOOM + 0.001, [api]);
  const fingers = useRef(new Map<number, [number, number]>());
  const spread = useRef(0);
  const apart = () => {
    const [p, q] = [...fingers.current.values()];
    return p && q ? Math.hypot(p[0] - q[0], p[1] - q[1]) : 0;
  };
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // by hand and not passive: React's own wheel handler can't prevent the
    // browser's zoom
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.deltaY <= 0 || !atFloor()) return;
      e.preventDefault();
      e.stopPropagation();
      fit();
    };
    el.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => el.removeEventListener("wheel", onWheel, { capture: true });
  }, [atFloor, fit]);

  // Excalidraw switches its minus button off at its floor: on again there,
  // while there is more of the drawing to show.
  useEffect(() => {
    if (!api) return;
    return api.onChange((_els, st) => {
      const zoom = st.zoom.value, minus = box.current?.querySelector<HTMLButtonElement>(".zoom-out-button");
      if (minus && zoom <= MIN_ZOOM) minus.disabled = whole.current > zoom - 0.001;
    });
  }, [api]);

  // The scene in the colours of the canvas's theme: Excalidraw's own dark
  // filter is off (`dark.ts`).
  const drawn = useMemo(() => (dark ? darkElements(elements) : elements), [dark, elements]);

  // a new scene: replace it, then fit it; a new theme only recolours it
  useEffect(() => {
    if (!api || !ready || !files) return;
    let live = true;
    // The same drawing made again, from a newer answer: a large one takes
    // seconds to redraw, and the viewer may have zoomed in meanwhile.
    const scene = `${dark} ${JSON.stringify(drawn)}`;
    const draw = () => {
      if (shown.current !== scene) {
        shown.current = scene;
        api.updateScene({
          elements: drawn as never,
          appState: { viewBackgroundColor: dark ? darkColor(PAPER) : PAPER },
        });
        // after the scene: it starts loading the images the scene shows
        api.addFiles(Object.values(files) as never);
        if (fitted.current !== elements) requestAnimationFrame(fit);
      }
      fitted.current = elements;
      held.current = { elements, fileName };
      // Once an image is loaded, Excalidraw redraws the elements that asked for
      // it. A scene that replaced them meanwhile would keep the grey placeholder,
      // so its images are given again, as new objects, when ours have loaded:
      // the same URLs, asked for after Excalidraw's.
      const missing = [...new Set(drawn.flatMap((e) => (e.type === "image" ? [String(e.fileId)] : [])))].filter((id) => files[id] && !loaded.current.has(id));
      if (!missing.length) return;
      void Promise.all(missing.map((id) => imageLoaded((files[id] as { dataURL: string }).dataURL))).then(() => {
        if (!live) return;
        missing.forEach((id) => loaded.current.add(id));
        api.updateScene({ elements: api.getSceneElements().map((e) => (e.type === "image" ? { ...e } : e)) });
      });
    };
    const fonts = fontsFor(drawn);
    waiting.current = fonts && fonts.then(() => live && draw());
    if (!fonts) draw();
    return () => {
      live = false;
    };
  }, [api, ready, files, elements, drawn, dark, fileName, fit]);

  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(() => requestAnimationFrame(fit));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, [fit]);

  // A click (not a drag) on a name opens its page: the element under the
  // pointer that carries `customData.href`, hit-tested by its box; an
  // external one (the signature's project link) opens in a new tab.
  const down = useRef<[number, number] | null>(null);
  const hrefAt = (clientX: number, clientY: number) => {
    if (!api) return null;
    const { x, y } = viewportCoordsToSceneCoords({ clientX, clientY }, api.getAppState());
    const hit = api
      .getSceneElements()
      .filter((e) => (e.customData as { href?: string } | undefined)?.href)
      .find((e) => x >= e.x - 4 && x <= e.x + e.width + 4 && y >= e.y - 4 && y <= e.y + e.height + 4);
    return (hit?.customData as { href?: string } | undefined)?.href ?? null;
  };

  const exporter = useCallback(
    async (kind: ExportKind) => {
      // another scene may come, with a wait of its own, during this one
      for (let w: typeof waiting.current | undefined; w !== waiting.current; ) await (w = waiting.current);
      const scene = held.current;
      if (!api || !scene) return;
      const els = lightElements(api.getSceneElements(), scene.elements);
      const fs = api.getFiles();
      const appState = { exportBackground: true, viewBackgroundColor: PAPER, exportWithDarkMode: kind.endsWith("dark"), exportScale: 2 };
      let blob: Blob, ext: string;
      if (kind === "excalidraw") {
        blob = new Blob([serializeAsJSON(els, { ...api.getAppState(), ...appState }, fs, "local")], { type: "application/json" });
        ext = "excalidraw";
      } else {
        const svg = await exportToSvg({ elements: els, appState, files: fs, exportPadding: 60 });
        const png = kind.startsWith("png");
        blob = png ? await svgToPng(svg) : new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
        ext = `${kind.endsWith("dark") ? "dark" : "light"}.${png ? "png" : "svg"}`;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${scene.fileName}.${ext}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    [api]
  );
  useEffect(() => onReady(exporter), [exporter, onReady]);

  return (
    <div
      ref={box}
      // The ground follows the CANVAS theme, not the app's: a light drawing
      // in a dark app must not sit in a dark frame.
      className={dark ? "infra-canvas h-full w-full bg-infra-paper-dark" : "infra-canvas h-full w-full bg-infra-paper"}
      // `?` would open Excalidraw's help: the shortcuts of its editor, which do
      // nothing on a read-only drawing (#669). Its buttons are hidden in
      // globals.css.
      onKeyDownCapture={(e) => {
        if (e.key === "?") e.stopPropagation();
        if ((e.ctrlKey || e.metaKey) && e.key === "-" && atFloor()) {
          e.preventDefault();
          e.stopPropagation();
          fit();
        }
      }}
      onClickCapture={(e) => {
        if (!(e.target as Element).closest(".zoom-out-button") || !atFloor()) return;
        e.stopPropagation();
        fit();
      }}
      onPointerDownCapture={(e) => {
        down.current = [e.clientX, e.clientY];
        if (e.pointerType !== "touch") return;
        fingers.current.set(e.pointerId, [e.clientX, e.clientY]);
        spread.current = apart();
      }}
      onPointerMoveCapture={(e) => {
        if (!fingers.current.has(e.pointerId)) return;
        fingers.current.set(e.pointerId, [e.clientX, e.clientY]);
        // two fingers closing at the floor: not Excalidraw's, or it jumps
        if (fingers.current.size === 2 && apart() < spread.current && atFloor()) {
          e.stopPropagation();
          fit();
        }
      }}
      onPointerCancelCapture={(e) => fingers.current.delete(e.pointerId)}
      onPointerUpCapture={(e) => {
        fingers.current.delete(e.pointerId);
        const d0 = down.current;
        down.current = null;
        if (!d0 || Math.hypot(e.clientX - d0[0], e.clientY - d0[1]) > 5) return;
        const href = hrefAt(e.clientX, e.clientY);
        if (href?.startsWith("https://")) window.open(href, "_blank", "noopener");
        else if (href) navigate(href);
      }}
      onPointerMove={(e) => {
        if (e.buttons || !api) return;
        if (hrefAt(e.clientX, e.clientY)) api.setCursor("pointer");
        else api.resetCursor();
      }}
    >
    <Excalidraw
      excalidrawAPI={setApi}
      theme={dark ? "dark" : "light"}
      viewModeEnabled
      zenModeEnabled
      initialData={{ elements: [], appState: { viewBackgroundColor: dark ? darkColor(PAPER) : PAPER, theme: dark ? "dark" : "light" } }}
      UIOptions={{
        canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false, changeViewBackgroundColor: false, clearCanvas: false, toggleTheme: false },
      }}
    />
    </div>
  );
}
