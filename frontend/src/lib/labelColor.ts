/**
 * Per-label deterministic colour. Same goals as `clusterColor.ts`:
 *
 *   1. Same label ID → same colour everywhere in the UI.
 *   2. Different IDs → almost always visibly different colour.
 *   3. INDEPENDENT of the user-picked accent — labels are categorical
 *      identifiers, they must stay stable when the theme rotates.
 *
 * Hash function and S/L tuning kept identical to clusterColor so the two
 * palettes share the same chromatic feel.
 */

export interface LabelPaletteEntry {
  // Lightness is the theme's `--chip-l` (globals.css), so a chip reads on
  // both the dark and the light background.
  borderColor: string; // 'hsl(hue 80% var(--chip-l) / 0.6)' — for chip borders
  color: string;       // 'hsl(hue 80% var(--chip-l))'       — for text / icon glyph
  bg: string;          // 'hsl(hue, 80%, 40%)'      — a solid tile background
}

function hashHue(s: string): number {
  let h = 0x811c9dc5; // FNV-1a 32-bit offset basis
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return Math.abs(h | 0) % 360;
}

export function labelColor(labelId: string): LabelPaletteEntry {
  const hue = hashHue(labelId);
  return {
    borderColor: `hsl(${hue} 80% var(--chip-l) / 0.6)`,
    color: `hsl(${hue} 80% var(--chip-l))`,
    bg: `hsl(${hue}, 80%, 40%)`,
  };
}
