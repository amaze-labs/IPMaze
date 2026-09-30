/**
 * The site card's photo band (spec §3.2): the site's photo, or — when it
 * has none — a static thumbnail of the real map centred on the site's pin,
 * carrying ONE chip: how fresh the speedtest report is.
 *
 * The map is the same MiniMap the detail uses, in its thumbnail mode (no
 * drag, no zoom, no attribution — the OSMF "small thumbnail" exception
 * documented on MiniMap), code-split so Leaflet only loads when a card
 * without a photo is actually on screen. Sites are few, so the tile cost
 * is a handful of requests.
 */
import { Suspense, lazy } from "react";

import type { Site } from "@/api/schemas";
import { siteImageSrc } from "@/lib/siteImage";
import { speedtestAge } from "@/lib/siteFormat";
import { cn } from "@/lib/utils";

const MiniMap = lazy(() =>
  import("@/components/map/MiniMap").then((m) => ({ default: m.MiniMap }))
);

const DOT = {
  fresh: "bg-success",
  stale: "bg-warning",
  none: "border-[1.5px] border-default-400 bg-transparent",
} as const;

export function SiteCardBand({ site, now }: { site: Site; now: number }) {
  const src = siteImageSrc(site.image_base64);
  const age = speedtestAge(site, now);
  const label =
    age.tone === "none" ? "No agent" : age.label === "just now" ? "Reported just now" : `Reported ${age.label} ago`;
  const title =
    age.tone === "none"
      ? "The speedtest agent has never reported for this site"
      : `Latest speedtest ${age.label === "just now" ? "just now" : `${age.label} ago`}` +
        (age.tone === "stale" ? " — older than 2 h" : "");

  return (
    <div className="relative h-24 shrink-0 overflow-hidden border-b border-foreground/[0.08] bg-content2">
      {src ? (
        <img src={src} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        // Decorative: the card itself is the link, so the map must not take
        // the click (or show Leaflet's grab cursor).
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <Suspense fallback={<div className="h-full w-full animate-pulse bg-content2" />}>
            <MiniMap latitude={site.latitude} longitude={site.longitude} zoom={12} />
          </Suspense>
        </div>
      )}
      <span
        title={title}
        className={cn(
          "absolute bottom-2.5 left-3 z-10 inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-full border border-foreground/[0.08] bg-content1 pl-2 pr-2.5 text-[11px] font-medium",
          age.tone === "none" ? "text-default-400" : age.tone === "stale" ? "text-warning" : "text-foreground"
        )}
      >
        <span aria-hidden className={cn("h-[7px] w-[7px] rounded-full", DOT[age.tone])} />
        {label}
      </span>
    </div>
  );
}
