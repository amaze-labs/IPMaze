import { Suspense, lazy } from "react";
import { ExternalLink, MapPin } from "lucide-react";

import type { Site } from "@/api/schemas";
import { CopyableValue } from "@/components/common/CopyableValue";
import { DetailsSection } from "@/components/common/DetailsSection";

// MiniMap is code-split: react-leaflet + leaflet (+ their CSS) only ship
// once a page that mounts a map renders.
const MiniMap = lazy(() =>
  import("@/components/map/MiniMap").then((m) => ({ default: m.MiniMap }))
);

export interface SiteLocationSectionProps {
  site: Pick<Site, "latitude" | "longitude">;
}

/** "45.78 N, 8.79 E" — hemisphere letters instead of signs. */
function hemi(v: number, pos: string, neg: string, digits: number) {
  return `${Math.abs(v).toFixed(digits)} ${v < 0 ? neg : pos}`;
}

/**
 * §3.3 item 7 — the site's lazy Leaflet mini-map, at the end of the
 * detail: coordinates are identity, not the answer. The coordinates copy
 * as plain decimal degrees ("lat, lon"), the form any map accepts.
 */
export function SiteLocationSection({ site }: SiteLocationSectionProps) {
  const { latitude: lat, longitude: lon } = site;
  const decimal = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  const osm = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=13/${lat}/${lon}`;

  return (
    <DetailsSection
      title="Location"
      icon={<MapPin size={12} />}
      padded={false}
      rightSlot={
        <a
          href={osm}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-[11px] text-primary-300 hover:underline underline-offset-2"
        >
          OpenStreetMap <ExternalLink size={11} />
        </a>
      }
    >
      <div className="@container">
        <div className="grid @2xl:grid-cols-[minmax(0,1fr)_16rem]">
          <div className="aspect-[4/3] @md:aspect-[16/7] w-full bg-content2">
            <Suspense fallback={<div className="h-full w-full bg-content2/40 animate-pulse" />}>
              <MiniMap latitude={lat} longitude={lon} showAttribution />
            </Suspense>
          </div>
          <div className="px-5 sm:px-6 py-4 border-t @2xl:border-t-0 @2xl:border-l border-foreground/[0.05]">
            <div className="text-[10px] uppercase tracking-[0.14em] text-default-400 mb-1">Coordinates</div>
            <CopyableValue value={decimal} kind="coordinates" className="font-mono tabular-nums text-[13px] text-foreground">
              {hemi(lat, "N", "S", 4)}, {hemi(lon, "E", "W", 4)}
            </CopyableValue>
          </div>
        </div>
      </div>
    </DetailsSection>
  );
}
