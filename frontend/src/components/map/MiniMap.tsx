import { useEffect, useMemo } from "react";
import L from "leaflet";
// Leaflet's CSS lives in the lazy MiniMap chunk so it doesn't ship to
// users who never open a page that mounts the map.
import "leaflet/dist/leaflet.css";

import { LeafletMap, LeafletMarker, useLeafletMap } from "./leaflet";
import { MapLibreTileLayer } from "./MapLibreTileLayer";

import { useTheme } from "@/theme/ThemeContext";

interface MiniMapProps {
  latitude: number;
  longitude: number;
  zoom?: number;
  /** A position read off the region (#717): another marker, and the map is
   *  zoomed out to the city. */
  estimated?: boolean;
  /**
   * Render the basemap credit over the map. Off by default.
   *
   * Every MiniMap is a static thumbnail — dragging, zooming and touch are
   * all disabled — which is what the OSMF Attribution Guidelines carve out
   * as the "small thumbnails/icons" exception, where the credit may be
   * omitted. Turn it ON for the one map that is the page's primary,
   * browsable view (the site detail map); leave it OFF for the list-card
   * thumbnails, where a credit per card is both noise and redundant.
   *
   * Do not flip the default: dropping the credit on a map a user can
   * actually explore would put us out of compliance with both the OSMF
   * guidelines and the OpenMapTiles terms.
   * https://osmfoundation.org/wiki/Licence/Attribution_Guidelines
   */
  showAttribution?: boolean;
}

const PIN_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">
  <defs>
    <linearGradient id="pinGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="var(--accent-300, #A78BFA)"/>
      <stop offset="100%" stop-color="var(--accent-500, #6D28D9)"/>
    </linearGradient>
    <filter id="pinGlow" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="3"/>
    </filter>
  </defs>
  <circle cx="20" cy="20" r="14" fill="url(#pinGrad)" opacity="0.35" filter="url(#pinGlow)"/>
  <circle cx="20" cy="20" r="8" fill="url(#pinGrad)"/>
  <circle cx="20" cy="20" r="3.2" fill="white"/>
</svg>
`;

/** A dashed circle: somewhere in here, not at a point. */
const ESTIMATE_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">
  <circle cx="20" cy="20" r="15" fill="var(--accent-500, #6D28D9)" fill-opacity="0.18" stroke="var(--accent-500, #6D28D9)" stroke-width="2" stroke-dasharray="4 4"/>
</svg>
`;
const CITY_ZOOM = 9;

export const LIGHT_STYLE = "https://tiles.openfreemap.org/styles/positron";
export const DARK_STYLE = "https://tiles.openfreemap.org/styles/dark";

/**
 * Recenters the Leaflet map whenever the lat/lng/zoom props change.
 * LeafletMap's `center` and `zoom` are only honored on first render.
 */
function MapRecenterer({
  latitude,
  longitude,
  zoom,
}: {
  latitude: number;
  longitude: number;
  zoom: number;
}) {
  const map = useLeafletMap();
  useEffect(() => {
    map.setView([latitude, longitude], zoom, { animate: true });
  }, [map, latitude, longitude, zoom]);
  return null;
}

export function MiniMap({
  latitude,
  longitude,
  zoom = 11,
  estimated = false,
  showAttribution = false,
}: MiniMapProps) {
  const level = estimated ? CITY_ZOOM : zoom;
  const { isDark } = useTheme();

  const icon = useMemo(
    () =>
      L.divIcon({
        html: estimated ? ESTIMATE_SVG : PIN_SVG,
        className: "ipmaze-marker",
        iconSize: [40, 40],
        iconAnchor: [20, 20],
      }),
    [estimated]
  );

  return (
    <div className="relative z-0 isolate h-full w-full">
      <LeafletMap
        center={[latitude, longitude]}
        zoom={level}
        options={{
          zoomControl: false,
          dragging: false,
          doubleClickZoom: false,
          scrollWheelZoom: false,
          touchZoom: false,
          attributionControl: false,
        }}
        className="h-full w-full"
      >
        {/* OpenFreeMap vector tiles: no API key, commercial use allowed, and
            `positron` / `dark` are native light and dark styles — no CSS
            filter hack needed to follow the theme. */}
        <MapLibreTileLayer styleUrl={isDark ? DARK_STYLE : LIGHT_STYLE} />
        <MapRecenterer latitude={latitude} longitude={longitude} zoom={level} />
        <LeafletMarker position={[latitude, longitude]} icon={icon} />
      </LeafletMap>
      {/* attributionControl is off on both Leaflet and MapLibre, so the
          credit is rendered here instead — bottom-LEFT, because the site
          card floats its public-address chip at bottom-right. The z-index
          stays low (2, same as the lifted Leaflet panes): it only has to
          clear the tile canvas. With a high value the label painted over
          modal backdrops (HeroUI's overlay sits at z-50), and the wrapper
          above isolates its own stacking context so it can't leak again. */}
      {showAttribution && <MapAttribution />}
    </div>
  );
}

/** The basemap credit, drawn over any map a user can explore. */
export function MapAttribution({ className = "left-1" }: { className?: string }) {
  return (
    <span className={`absolute bottom-0.5 z-[2] select-none text-[9px] text-foreground-500 ${className}`}>
      <a
        href="https://www.openmaptiles.org/"
        target="_blank"
        rel="noreferrer"
        className="underline-offset-2 hover:underline"
      >
        © OpenMapTiles
      </a>{" "}
      <a
        href="https://www.openstreetmap.org/copyright"
        target="_blank"
        rel="noreferrer"
        className="underline-offset-2 hover:underline"
      >
        © OpenStreetMap
      </a>
    </span>
  );
}
