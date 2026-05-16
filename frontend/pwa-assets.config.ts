import {
  defineConfig,
  minimal2023Preset as preset,
} from "@vite-pwa/assets-generator/config";

// Source for every PWA icon (favicons, apple-touch-icon, maskable + standard
// PWA icons). The generator handles padding for maskable variants
// automatically, so the source PNG/JPG should be the bare glyph on a
// transparent or solid background, no padding inside.
export default defineConfig({
  headLinkOptions: { preset: "2023" },
  preset,
  images: ["public/logo.jpg"],
});
