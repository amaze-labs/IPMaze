/**
 * The mesh technologies offered as one-click chips in the mesh dialogs
 * (#343); any other is typed. `Overlay.provider` is a free string and
 * nothing branches on it: these are suggestions, not a closed set.
 */
export const TECHNOLOGIES = ["NetBird", "Tailscale", "ZeroTier", "WireGuard"];

/**
 * Whether a typed or stored technology is the chip `tech` (#400): the same
 * name up to case and surrounding spaces, so `wireguard` and a synced
 * `netbird` light their chip. Highlight only — the value is never
 * rewritten to the chip's spelling: an integration filters on what it
 * stored (`GET /api/overlays?provider=` is exact).
 */
export function isTechnology(value: string, tech: string): boolean {
  return value.trim().toLowerCase() === tech.toLowerCase();
}
