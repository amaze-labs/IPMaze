// Post-processes the "any" purpose PWA icons (the ones browsers and
// the OS use *as-is* in tabs / launchers) so they get a soft corner
// radius instead of the hard squares the assets-generator emits.
//
// `apple-touch-icon-*.png` is intentionally left alone — iOS applies
// its own squircle mask on top.
// `maskable-icon-*.png` is also left alone — Android applies the
// adaptive-icon mask on top.

import sharp from "sharp";
import { statSync } from "node:fs";

const TARGETS = [
  "public/pwa-64x64.png",
  "public/pwa-192x192.png",
  "public/pwa-512x512.png",
];

// 22% of the side — close to iOS's "continuous corner" curvature
// without going so far that small sizes (64×64) look like circles.
const RADIUS_PCT = 0.22;

async function roundCorners(file) {
  const img = sharp(file);
  const { width, height } = await img.metadata();
  const r = Math.round(Math.min(width, height) * RADIUS_PCT);
  const mask = Buffer.from(
    `<svg width="${width}" height="${height}"><rect x="0" y="0" width="${width}" height="${height}" rx="${r}" ry="${r}" fill="#fff"/></svg>`,
  );
  // ensureAlpha so transparent corners actually become transparent
  // (the assets-generator emits opaque PNGs by default for "any"
  // purpose).
  const buf = await img
    .ensureAlpha()
    .composite([{ input: mask, blend: "dest-in" }])
    .png()
    .toBuffer();
  await sharp(buf).toFile(file);
  console.log(`  rounded ${file} (r=${r}px)`);
}

console.log("Rounding PWA icon corners...");
for (const t of TARGETS) {
  try {
    statSync(t);
    await roundCorners(t);
  } catch {
    console.warn(`  skipped (missing): ${t}`);
  }
}
console.log("Done.");
