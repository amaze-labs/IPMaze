import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// We deliberately avoid `__dirname` / `node:path` here so vite.config.ts
// type-checks without an explicit `@types/node` dev-dependency. Vite
// accepts an absolute path for the `@` alias, and `new URL` with
// `import.meta.url` is an ECMAScript-standard way to produce one.
const srcPath = new URL("./src/", import.meta.url).pathname;

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": srcPath },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": { target: "http://localhost:8000", changeOrigin: true, secure: false },
      "/health": "http://localhost:8000",
      "/docs": "http://localhost:8000",
      "/openapi.json": "http://localhost:8000",
    },
  },
});
