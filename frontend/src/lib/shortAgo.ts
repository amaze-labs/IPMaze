import i18n from "@/i18n";

/** Units past a minute, each with how many of it make the next one. */
const STEPS: [size: number, unit: "m" | "h" | "d" | "w" | "mo"][] = [
  [60, "m"],
  [24, "h"],
  [7, "d"],
  [4.35, "w"],
  [12, "mo"],
];

/**
 * How long ago `at` was, compact: `just now`, `12m`, `5h`, `3d`, `2w`,
 * `4mo`, `1y`. The one time-ago the app prints — host rows, site cards,
 * the site header and tiles — so a caller adds its own words around it
 * ("updated 5m ago", "reported · 5m"), never its own units.
 *
 * Floors, so it never says more time has passed than has; anything under a
 * minute, or in the future (clock skew), is `just now`. An unparseable
 * timestamp is `—`. Pure: `now` is a parameter so it can be pinned.
 */
export function shortAgo(at: string | number | Date, now: number | Date = Date.now()): string {
  const t = typeof at === "string" ? Date.parse(at) : typeof at === "number" ? at : at.getTime();
  const n = typeof now === "number" ? now : now.getTime();
  if (!Number.isFinite(t) || !Number.isFinite(n)) return "—";
  const s = (n - t) / 1000;
  if (s < 60) return i18n.t("common:time.justNow");
  let v = s / 60;
  for (const [size, unit] of STEPS) {
    if (v < size) return unitAgo(unit, Math.floor(v));
    v /= size;
  }
  return unitAgo("y", Math.floor(v));
}

// `count` too, so a language can say "1 mese / 3 mesi" (#333); English keeps
// one compact form per unit.
const unitAgo = (unit: "m" | "h" | "d" | "w" | "mo" | "y", n: number) =>
  i18n.t(`common:time.units.${unit}`, { n, count: n });
