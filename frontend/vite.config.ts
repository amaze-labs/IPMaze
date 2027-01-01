import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

// We deliberately avoid `__dirname` / `node:path` here so vite.config.ts
// type-checks without an explicit `@types/node` dev-dependency. Vite
// accepts an absolute path for the `@` alias, and `new URL` with
// `import.meta.url` is an ECMAScript-standard way to produce one.
const srcPath = new URL("./src/", import.meta.url).pathname;

// Excalidraw (the Infrastructure page only) ships its optional pieces as
// dozens of chunks — Mermaid, KaTeX, ELK, ~60 locales, ~6 MB in all. They go
// to `assets/x/`, and only the CORE the drawings need is precached (#382,
// `canvasCore` below): the rest stays network-only, so installing the PWA
// doesn't download it for every user.
const LAZY_ONLY = /\/node_modules\/(@excalidraw|mermaid|katex|cytoscape|elkjs|dagre|@braintree|roughjs|perfect-freehand)/;

// What the canvas loads besides its static imports, captured while drawing
// the three views and running every export (#382): Excalidraw's `en` locale
// (it is never given a `langCode`, so its UI is always English) and the
// font subsetting of the SVG / PNG export (worker, with its main-thread
// fallback). Each must be found, or the build fails.
const CANVAS_DYNAMIC = [
  /@excalidraw\/excalidraw\/dist\/prod\/locales\/en-\w+\.js$/,
  /@excalidraw\/excalidraw\/dist\/prod\/subset-worker\.chunk\.js$/,
  /@excalidraw\/excalidraw\/dist\/prod\/subset-shared\.chunk\.js$/,
];
// The fonts the scenes draw with (`FONT_ID` in lib/infra/draw.ts), every
// unicode-range subset: a fallback font measures text differently and
// breaks the boxes' sizes.
const CANVAS_FONTS = ["Excalifont", "Nunito", "Cascadia"].map((f) => `excalidraw/fonts/${f}/`);

// The files the Infrastructure canvas needs to draw offline (#382), read off
// the bundle graph — never off file names: the InfraCanvas chunk and the
// CANVAS_DYNAMIC ones, their static imports, and those chunks' CSS / assets.
const canvasCore = new Set<string>();
const canvasCorePlugin: Plugin = {
  name: "ipmaze-canvas-core",
  apply: "build",
  generateBundle(_, bundle) {
    canvasCore.clear();
    const chunks = Object.values(bundle).flatMap((c) => (c.type === "chunk" ? [c] : []));
    const entry = chunks.find((c) => c.name === "InfraCanvas");
    if (!entry) this.error("canvas core (#382): no InfraCanvas chunk in the bundle");
    const roots = [entry, ...CANVAS_DYNAMIC.map((re) => {
      const c = chunks.find((x) => x.facadeModuleId && re.test(x.facadeModuleId));
      if (!c) this.error(`canvas core (#382): no chunk for ${re}`);
      return c;
    })];
    const walk = (file: string) => {
      const c = bundle[file];
      if (canvasCore.has(file) || c?.type !== "chunk") return;
      canvasCore.add(file);
      c.viteMetadata?.importedCss.forEach((f) => canvasCore.add(f));
      c.viteMetadata?.importedAssets.forEach((f) => canvasCore.add(f));
      c.imports.forEach(walk);
    };
    roots.forEach((c) => walk(c.fileName));
  },
};

// The SPA's top-level routes (App.tsx), besides `/`: the only paths the
// service worker answers offline with the app shell (navigateFallbackAllowlist
// below). Keep in step with App.tsx.
const SPA_ROUTES = [
  "sites", "networks", "hosts", "appliances", "in-line-devices", "vips", "clusters", "wifis",
  "labels", "pages", "gaps", "found", "infrastructure", "workspaces",
  "login", "register", "forgot-password", "reset-password", "confirm-email",
  "invite",
];

export default defineConfig({
  // MapLibre spawns its worker with `{ type: "module" }`, so the worker
  // chunk Vite emits for `?worker&url` has to be an ES module too — the
  // default "iife" output would fail to parse as a module script.
  worker: { format: "es" },
  build: {
    rollupOptions: {
      output: {
        chunkFileNames: (chunk) =>
          chunk.moduleIds.some((id) => LAZY_ONLY.test(id)) || chunk.name === "InfraCanvas"
            ? "assets/x/[name]-[hash].js"
            : "assets/[name]-[hash].js",
        assetFileNames: (asset) =>
          (asset.names ?? []).some((n) => n.startsWith("InfraCanvas")) ? "assets/x/[name]-[hash][extname]" : "assets/[name]-[hash][extname]",
      },
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    canvasCorePlugin,
    VitePWA({
      // "prompt", NOT "autoUpdate" (#137), even though the update is applied
      // without asking: main.tsx answers `onNeedRefresh` with `updateSW(true)`
      // itself, so the new worker only takes over when we say so and the
      // reload follows its activation. In autoUpdate mode the plugin never
      // calls `onNeedRefresh` and `updateServiceWorker()` is guarded by
      // `if (!auto)`, leaving the only update path an implicit reload from
      // whichever tab happened to witness the activation.
      registerType: "prompt",
      // SW shouldn't cache the API; precaches the SPA shell + static
      // assets only, with a navigate-fallback to index.html so deep
      // routes (e.g. /sites/<uuid>) keep working offline.
      //
      // The fallback is an ALLOWLIST of the SPA's own routes (#281). A
      // navigate-fallback is resolved entirely inside the SW, so a path
      // it covers never reaches the server: with a catch-all, an installed
      // SW would answer the API docs, or another app a reverse proxy
      // serves on the same origin (/grafana, /admin, …), with the IPMaze
      // shell. Anything not listed goes to the network, where FastAPI
      // still serves the SPA for an unknown path — so online nothing
      // changes, and only these routes work offline. A NEW top-level route
      // in App.tsx goes in SPA_ROUTES. Workbox matches pathname + search,
      // hence the `?` in the tail (`/hosts?site=…`).
      workbox: {
        globPatterns: [
          "**/*.{js,mjs,css,html,svg,png,jpg,jpeg,webp,ico,woff2}",
        ],
        // Excalidraw's chunks and fonts: only the canvas core and its fonts
        // are precached (#382). The filter is a transform, not globIgnores:
        // the core is known only once the bundle is. Workbox has already
        // dropped anything over maximumFileSizeToCacheInBytes by then, so a
        // core file missing here fails the build instead of the offline page.
        manifestTransforms: [
          async (entries) => {
            const missing = [...canvasCore].filter((f) => !entries.some((e) => e.url === f));
            if (!canvasCore.size || missing.length) {
              throw new Error(`canvas core (#382) not precached: ${missing.join(", ") || "core not computed"}`);
            }
            const noFont = CANVAS_FONTS.filter((dir) => !entries.some((e) => e.url.startsWith(dir)));
            if (noFont.length) {
              throw new Error(`canvas core (#382): no font under ${noFont.join(", ")}`);
            }
            const keep = (url: string) =>
              url.startsWith("assets/x/") ? canvasCore.has(url) : !url.startsWith("excalidraw/") || CANVAS_FONTS.some((dir) => url.startsWith(dir));
            return { manifest: entries.filter((e) => keep(e.url)), warnings: [] };
          },
        ],
        // The main chunk is ~2.4 MiB (HeroUI + React Aria + i18next, #330;
        // since Vite 8.4 it also holds what were the i18n, jsx-runtime and
        // rolldown-runtime chunks); workbox skips anything over its 2 MiB
        // default, and a skipped main chunk means no app offline at all.
        // Raise it with the chunk: the margin left is ~0.6 MiB.
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        navigateFallback: "/index.html",
        navigateFallbackAllowlist: [
          /^\/(\?|$)/,
          new RegExp(`^/(${SPA_ROUTES.join("|")})(/|\\?|$)`),
        ],
        cleanupOutdatedCaches: true,
        // Belt-and-suspenders: any future runtime-caching rule could
        // accidentally start caching auth/login/oidc-callback bodies.
        // Pin /api/ and /health to NetworkOnly so adding new handlers
        // later can't break the contract.
        runtimeCaching: [
          {
            urlPattern: ({ url }: { url: URL }) =>
              url.pathname.startsWith("/api/") || url.pathname === "/health",
            handler: "NetworkOnly",
          },
        ],
      },
      // Static assets generated by `npm run generate-pwa-assets` —
      // included so they end up in the precache. `logo.svg` is the
      // brand image rendered in the sidebar / login hero / mobile
      // header; precaching keeps the UI from flashing a broken image
      // on first paint when offline.
      includeAssets: [
        "favicon.ico",
        "apple-touch-icon-180x180.png",
        "maskable-icon-512x512.png",
        "logo.svg",
      ],
      manifest: {
        name: "IPMaze — IP Address Management",
        short_name: "IPMaze",
        description: "Lightweight IPAM for homelabs and small networks.",
        theme_color: "#000000",
        background_color: "#000000",
        display: "standalone",
        orientation: "any",
        start_url: "/",
        scope: "/",
        lang: "en",
        categories: ["productivity", "utilities", "developer"],
        icons: [
          { src: "pwa-64x64.png", sizes: "64x64", type: "image/png" },
          { src: "pwa-192x192.png", sizes: "192x192", type: "image/png" },
          { src: "pwa-512x512.png", sizes: "512x512", type: "image/png" },
          {
            src: "maskable-icon-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      // Plugin would auto-inject `import "virtual:pwa-register"` into
      // the entry; we register manually from main.tsx instead so the
      // lifecycle hooks are in one place.
      injectRegister: false,
    }),
  ],
  resolve: {
    alias: { "@": srcPath },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:8000",
        changeOrigin: true,
        secure: false,
      },
      "/health": "http://localhost:8000",
      "/docs": "http://localhost:8000",
      "/openapi.json": "http://localhost:8000",
      "/llms.txt": "http://localhost:8000",
    },
  },
});
