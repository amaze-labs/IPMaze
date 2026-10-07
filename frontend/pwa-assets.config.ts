import {
  defineConfig,
  minimal2023Preset as preset,
} from "@vite-pwa/assets-generator/config";

// The logo's own tile colour. Apple doesn't allow transparent pixels in
// apple-touch-icon — the OS composites them on white — and Android's
// adaptive mask crops the maskable icon to any shape, so both are laid
// on this opaque ground: the tile's rounded corners vanish into it and
// the icon reads edge to edge. iOS applies its own squircle mask on top,
// so the apple icon must NOT be pre-rounded.
const TILE_BG = "#0c1118";

export default defineConfig({
  headLinkOptions: { preset: "2023" },
  preset: {
    ...preset,
    // Full-bleed tile; the default 30% padding keeps the mark inside the
    // 80% safe-zone circle.
    maskable: {
      ...preset.maskable,
      resizeOptions: { ...preset.maskable.resizeOptions, background: TILE_BG },
    },
    apple: {
      ...preset.apple,
      // Glyph fills the full 180×180 canvas — iOS adds the corner radius.
      padding: 0,
      resizeOptions: {
        ...preset.apple.resizeOptions,
        background: TILE_BG,
        fit: "contain",
      },
    },
  },
  images: ["public/logo.svg"],
});
