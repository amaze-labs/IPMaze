import type { SiteColor } from "@/api/schemas";

/** A site's colour as CSS (#247): `--site-<key>`, one value per theme. A site
 *  without one (an old backend, a row written around the API) is slate. */
export const siteColorVar = (color: SiteColor | null | undefined) => `var(--site-${color ?? "slate"})`;

/** The 3 px band down the left edge of a per-site group. Its parent must be
 *  `relative`; it sits above the group's own backgrounds and takes no clicks. */
export function SiteBand({ color }: { color: SiteColor | null | undefined }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-y-0 left-0 z-20 w-[3px]"
      style={{ background: siteColorVar(color) }}
    />
  );
}
