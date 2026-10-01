// Self-hosts Excalidraw's fonts (the Infrastructure page draws with them):
// copies node_modules/@excalidraw/excalidraw/dist/prod/fonts into
// public/excalidraw/fonts, minus Xiaolai (the 12 MB CJK fallback). The page
// sets window.EXCALIDRAW_ASSET_PATH = "/excalidraw/", so nothing is fetched
// from a CDN. Runs before `dev` and `build`; the target is git-ignored.
import { cpSync, existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules/@excalidraw/excalidraw/dist/prod/fonts");
const dst = join(root, "public/excalidraw/fonts");
if (!existsSync(src)) {
  console.error(`copy-excalidraw-fonts: ${src} is missing — run npm install`);
  process.exit(1);
}
rmSync(dst, { recursive: true, force: true });
cpSync(src, dst, { recursive: true, filter: (p) => !p.includes("Xiaolai") });
console.log("copy-excalidraw-fonts: ok");
