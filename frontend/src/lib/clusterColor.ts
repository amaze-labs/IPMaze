/**
 * Hash a cluster ID into a deterministic hue and produce a border-only
 * HSL chip color. Goals:
 *
 * 1. Same UUID → same colour every time, anywhere in the UI.
 * 2. Different UUIDs → almost always visibly different colour.
 *
 * The earlier version mapped hash → 6 buckets, which gave a ~28% chance
 * of collision with just 4 clusters (birthday paradox). Switching to the
 * full 360° HSL hue range drops that to roughly 1.5%, and even when two
 * hues are mathematically close they read as distinct because human
 * vision discriminates well across a couple of degrees.
 *
 * Hash function: FNV-1a 32-bit — fast, deterministic, well-distributed
 * for short ASCII strings (UUIDs are exactly this).
 *
 * The chip is intentionally BORDER-ONLY (no background fill) so cluster
 * chips can never be confused with the FILLED status chips of the IP
 * map (Used / Gateway / DHCP / VIP / …).
 */

export interface ClusterPaletteEntry {
  borderColor: string; // CSS color string — apply via inline `style`
  color: string;
  /** Faint wash of the same hue, for blocks (the Clusters board), not chips. */
  fill: string;
}

function hashHue(s: string): number {
  let h = 0x811c9dc5; // FNV-1a 32-bit offset basis
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    // FNV prime, multiplied with imul to stay in 32-bit unsigned range.
    h = Math.imul(h, 0x01000193);
  }
  // `| 0` collapses to signed 32-bit; abs + modulo gives a hue in [0, 359].
  return Math.abs(h | 0) % 360;
}

export function clusterColor(clusterId: string): ClusterPaletteEntry {
  const hue = hashHue(clusterId);
  // Lightness is `--chip-l` (globals.css): 65% on the dark theme, roughly
  // Tailwind's *-400 shades; much darker on the light one, where a 65%
  // yellow or cyan on white was all but invisible.
  return {
    borderColor: `hsl(${hue} 80% var(--chip-l) / 0.6)`,
    color: `hsl(${hue} 80% var(--chip-l))`,
    fill: `hsl(${hue} 80% var(--chip-l) / 0.08)`,
  };
}
