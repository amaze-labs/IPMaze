import { useEffect } from "react";
import { useMap } from "react-leaflet";
import L from "leaflet";
// Side-effect import: registers `L.maplibreGL` and augments the `leaflet`
// module types with the MaplibreGL layer class.
import "@maplibre/maplibre-gl-leaflet";
// MapLibre's CSS is imported once, here, so it travels in the same lazy
// chunk as Leaflet's own CSS instead of shipping to every route.
import "maplibre-gl/dist/maplibre-gl.css";

interface MapLibreTileLayerProps {
  /** URL of a MapLibre style JSON (e.g. an OpenFreeMap style endpoint). */
  styleUrl: string;
}

/**
 * Renders a MapLibre GL vector basemap inside a Leaflet map.
 *
 * The layer is torn down and rebuilt whenever `styleUrl` changes: swapping a
 * style on a live MapLibre instance embedded in Leaflet leaves stale sources
 * and glyph caches behind, and a remount is cheap for a map this small.
 */
export function MapLibreTileLayer({ styleUrl }: MapLibreTileLayerProps) {
  const map = useMap();

  useEffect(() => {
    // MapLibre draws its own attribution control; ours is a static overlay
    // rendered by MiniMap so it can't be panned out of view.
    const layer = L.maplibreGL({
      style: styleUrl,
      attributionControl: false,
    });
    layer.addTo(map);
    return () => {
      map.removeLayer(layer);
    };
  }, [map, styleUrl]);

  return null;
}
