import {
  defineConfig,
  minimal2023Preset as preset,
} from "@vite-pwa/assets-generator/config";

// Apple doesn't allow transparent pixels in apple-touch-icon — the OS
// composites them on white. Force an opaque dark background so the
// icon reads as edge-to-edge navy on the home screen instead of
// "logo with white halo". iOS still applies its own squircle mask on
// top, so the source PNG must NOT be pre-rounded.
const APPLE_BG = "#0F0E2A";

export default defineConfig({
  headLinkOptions: { preset: "2023" },
  preset: {
    ...preset,
    apple: {
      ...preset.apple,
      // Glyph fills the full 180×180 canvas — iOS adds the corner radius.
      padding: 0,
      resizeOptions: {
        ...preset.apple.resizeOptions,
        background: APPLE_BG,
        fit: "contain",
      },
    },
  },
  images: ["public/logo.jpg"],
});
