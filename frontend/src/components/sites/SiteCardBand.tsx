/**
 * The site card's band (spec §3.2): ALWAYS a static thumbnail of the real
 * map centred on the site's pin — never the photo, which only the detail
 * header shows (the user's call: the list reads as a map of places) —
 * carrying ONE chip: how fresh the speedtest report is — none at all when
 * `speedtestAge` says no agent is expected and none reported. The site's emoji,
 * when it has one, sits before its name on the card instead.
 *
 * The map is the same MiniMap the detail uses, in its thumbnail mode (no
 * drag, no zoom, no attribution — the OSMF "small thumbnail" exception
 * documented on MiniMap), code-split so Leaflet only loads when a card is
 * actually on screen. Sites are few, so the tile cost is a handful of
 * requests.
 */
import { Suspense, lazy } from "react";

import type { Site } from "@/api/schemas";
import { speedtestAge } from "@/lib/siteFormat";
import { cn } from "@/lib/utils";

const MiniMap = lazy(() =>
  import("@/components/map/MiniMap").then((m) => ({ default: m.MiniMap }))
);

const DOT = {
  fresh: "bg-success",
  stale: "bg-warning",
  none: "border-[1.5px] border-default-400 bg-transparent",
  off: "",
} as const;

export function SiteCardBand({ site, now }: { site: Site; now: number }) {
  const age = speedtestAge(site, now);
  const label =
    age.tone === "none" ? "No speedtest" : age.label === "just now" ? "Reported just now" : `Reported ${age.label} ago`;
  const title =
    age.tone === "none"
      ? "No speedtest has been reported for this site"
      : `Latest speedtest ${age.label === "just now" ? "just now" : `${age.label} ago`}` +
        (age.tone === "stale" ? " — older than 2 h" : "");

  // The map is composited (a MapLibre WebGL canvas in Leaflet's translate3d
  // panes), and some engines (Safari) clip a composited layer to the card's
  // plain rectangle, ignoring its radius: the map came out square at the
  // card's top corners. A clip-path is a real mask, so the band trims the
  // map itself, to the card's inner radius (20px minus the 1px border).
  return (
    <div className="relative isolate h-24 shrink-0 overflow-hidden border-b border-foreground/[0.08] bg-content2 [clip-path:inset(0_round_19px_19px_0_0)]">
      {/* Decorative: the card itself is the link, so the map must not take
          the click (or show Leaflet's grab cursor). */}
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <Suspense fallback={<div className="h-full w-full animate-pulse bg-content2" />}>
          <MiniMap latitude={site.latitude} longitude={site.longitude} zoom={12} />
        </Suspense>
      </div>
      {age.tone !== "off" && (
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
      )}
    </div>
  );
}
