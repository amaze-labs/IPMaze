/**
 * The site card's band (spec §3.2): a static thumbnail of the real map
 * centred on the site's pin — never the photo, which only the detail header
 * shows (the user's call: the list reads as a map of places); a site without
 * a position (#572) has a plain band with its emoji, else an icon —
 * carrying at most ONE chip: how fresh the speedtest report is. None at all
 * without a speedtest, unless the site expects an agent: then the chip is
 * the "No speedtest yet" warning (`speedtestAge`, #190). The site's emoji,
 * when it has one, sits before its name on the card instead.
 *
 * The map is the same MiniMap the detail uses, in its thumbnail mode (no
 * drag, no zoom, no attribution — the OSMF "small thumbnail" exception
 * documented on MiniMap), code-split so Leaflet only loads when a card is
 * actually on screen. Sites are few, so the tile cost is a handful of
 * requests.
 */
import { Suspense, lazy } from "react";
import { MapPin } from "lucide-react";

import type { Site } from "@/api/schemas";
import { sitePosition, speedtestAge, speedtestChipLabel, speedtestChipTitle } from "@/lib/siteFormat";
import { cn } from "@/lib/utils";

const MiniMap = lazy(() =>
  import("@/components/map/MiniMap").then((m) => ({ default: m.MiniMap }))
);

const DOT = {
  fresh: "bg-success",
  old: "bg-default-400",
  stale: "bg-warning",
  missing: "border-[1.5px] border-warning bg-transparent",
} as const;

export function SiteCardBand({ site, now }: { site: Site; now: number }) {
  const age = speedtestAge(site, now);
  const position = sitePosition(site);

  // The map is composited (a MapLibre WebGL canvas in Leaflet's translate3d
  // panes), and some engines (Safari) clip a composited layer to the card's
  // plain rectangle, ignoring its radius: the map came out square at the
  // card's top corners. A clip-path is a real mask, so the band trims the
  // map itself, to the card's inner radius (20px minus the 1px border).
  return (
    <div className="relative isolate h-40 shrink-0 overflow-hidden border-b border-foreground/[0.08] bg-content2 [clip-path:inset(0_round_19px_19px_0_0)]">
      {/* Decorative: the card itself is the link, so the map must not take
          the click (or show Leaflet's grab cursor). */}
      <div aria-hidden className="pointer-events-none absolute inset-0">
        {position ? (
          <Suspense fallback={<div className="h-full w-full animate-pulse bg-content2" />}>
            <MiniMap latitude={position.lat} longitude={position.lon} estimated={position.estimated} zoom={12} />
          </Suspense>
        ) : (
          <div className="grid h-full w-full place-items-center text-[44px] leading-none text-default-400">
            {site.icon_emoji ?? <MapPin size={32} strokeWidth={1.5} />}
          </div>
        )}
      </div>
      {age && (
        <span
          title={speedtestChipTitle(age)}
          className={cn(
            "absolute bottom-2.5 left-3 z-10 inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-full border border-foreground/[0.08] bg-content1 pl-2 pr-2.5 text-[11px] font-medium",
            age.warning ? "text-warning" : "text-foreground"
          )}
        >
          <span aria-hidden className={cn("h-[7px] w-[7px] rounded-full", DOT[age.tone])} />
          {speedtestChipLabel(age)}
        </span>
      )}
    </div>
  );
}
