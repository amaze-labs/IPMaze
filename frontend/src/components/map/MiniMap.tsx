import { useEffect, useMemo } from "react";
import { MapContainer, Marker, useMap } from "react-leaflet";
import L from "leaflet";
// Leaflet's CSS lives in the lazy MiniMap chunk so it doesn't ship to
// users who never open a page that mounts the map.
import "leaflet/dist/leaflet.css";

import { MapLibreTileLayer } from "./MapLibreTileLayer";

import { useTheme } from "@/theme/ThemeContext";

interface MiniMapProps {
  latitude: number;
  longitude: number;
  zoom?: number;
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

const LIGHT_STYLE = "https://tiles.openfreemap.org/styles/positron";
const DARK_STYLE = "https://tiles.openfreemap.org/styles/dark";

/**
 * Recenters the Leaflet map whenever the lat/lng/zoom props change.
 * MapContainer's `center` and `zoom` are only honored on first render.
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
  const map = useMap();
  useEffect(() => {
    map.setView([latitude, longitude], zoom, { animate: true });
  }, [map, latitude, longitude, zoom]);
  return null;
}

export function MiniMap({ latitude, longitude, zoom = 11 }: MiniMapProps) {
  const { isDark } = useTheme();

  const icon = useMemo(
    () =>
      L.divIcon({
        html: PIN_SVG,
        className: "ipmaze-marker",
        iconSize: [40, 40],
        iconAnchor: [20, 20],
      }),
    []
  );

  return (
    <div className="relative h-full w-full">
      <MapContainer
        center={[latitude, longitude]}
        zoom={zoom}
        zoomControl={false}
        dragging={false}
        doubleClickZoom={false}
        scrollWheelZoom={false}
        touchZoom={false}
        attributionControl={false}
        className="h-full w-full"
      >
        {/* OpenFreeMap vector tiles: no API key, commercial use allowed, and
            `positron` / `dark` are native light and dark styles — no CSS
            filter hack needed to follow the theme. */}
        <MapLibreTileLayer styleUrl={isDark ? DARK_STYLE : LIGHT_STYLE} />
        <MapRecenterer latitude={latitude} longitude={longitude} zoom={zoom} />
        <Marker position={[latitude, longitude]} icon={icon} />
      </MapContainer>
      {/* attributionControl is off on both Leaflet and MapLibre, so the
          required OpenMapTiles / OpenStreetMap credit is rendered here. */}
      <span className="pointer-events-none absolute bottom-0.5 right-1 z-[400] select-none text-[9px] text-foreground-400/70">
        © OpenMapTiles © OpenStreetMap
      </span>
    </div>
  );
}
