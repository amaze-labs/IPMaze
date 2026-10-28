import { defineConfig } from "vite";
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
// to `assets/x/` and stay OUT of the service worker's precache (globIgnores
// below), so installing the PWA doesn't download them for every user; the
// page fetches them over the network when it opens.
const LAZY_ONLY = /\/node_modules\/(@excalidraw|mermaid|katex|cytoscape|elkjs|dagre|@braintree|roughjs|perfect-freehand)/;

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
      // routes (e.g. /sites/<uuid>) keep working offline. The deny
      // list keeps API / docs / health out of the SPA fallback so
      // they still talk to the backend.
      //
      // It also has to keep out the paths that belong to OTHER apps on
      // the same origin. In production app.ipmaze.net is one origin
      // fronted by Caddy: /admin, /plan, /metrics and /ready are routed
      // to the admin proxy container, everything else to IPMaze. A
      // navigate-fallback is resolved entirely inside the SW, so without
      // these entries an installed SW answers /admin/login from the
      // precache with the IPMaze shell and the request never reaches
      // Caddy at all — which is why the bug showed on Firefox (SW
      // installed) but not Safari (SW evicted by ITP). The `(\/|$)`
      // tail anchors each prefix to a full path segment, so /admin and
      // /admin/login are excluded while a future SPA route that merely
      // starts with those letters is not.
      //
      // /outpost.goauthentik.io/ is authentik's forward-auth endpoint:
      // Caddy puts an authentik login in front of /admin, and authentik
      // sends the browser back to /outpost.goauthentik.io/callback on
      // this origin. Answered from the precache, that callback never
      // reaches Caddy and the login ends on a blank IPMaze shell.
      workbox: {
        globPatterns: [
          "**/*.{js,mjs,css,html,svg,png,jpg,jpeg,webp,ico,woff2}",
        ],
        // Excalidraw's chunks and fonts: network-only (see LAZY_ONLY above).
        globIgnores: ["assets/x/**", "excalidraw/**"],
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [
          /^\/api\//,
          /^\/health$/,
          /^\/docs/,
          /^\/openapi\.json$/,
          // Served by the admin proxy, not by IPMaze — see above.
          /^\/admin(\/|$)/,
          /^\/plan(\/|$)/,
          /^\/metrics$/,
          /^\/ready$/,
          // Served by authentik's outpost (forward auth for /admin).
          /^\/outpost\.goauthentik\.io\//,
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
    },
  },
});
