import { useEffect } from "react";
import L from "leaflet";

import { useLeafletMap } from "./leaflet";
import { setWorkerUrl } from "maplibre-gl";
// Side-effect import: registers `L.maplibreGL` and augments the `leaflet`
// module types with the MaplibreGL layer class.
import "@maplibre/maplibre-gl-leaflet";
// MapLibre's CSS is imported once, here, so it travels in the same lazy
// chunk as Leaflet's own CSS instead of shipping to every route.
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre resolves its worker at runtime with
// `new URL("./maplibre-gl-worker.mjs", import.meta.url)`, building the
// filename from a variable. Rolldown can't follow that, so it never emits
// the worker and the browser 404s on /assets/maplibre-gl-worker.mjs —
// which a module worker reports as NS_ERROR_CORRUPTED_CONTENT, leaving the
// basemap blank. `?worker&url` makes Vite bundle the worker (it has its
// own imports into maplibre-gl-shared, so a plain `?url` copy would break)
// and hand back the hashed asset URL to point MapLibre at.
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

// Module scope: MapLibre reads this once, when it spins up its dispatcher.
setWorkerUrl(maplibreWorkerUrl);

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
  const map = useLeafletMap();

  useEffect(() => {
    // MapLibre draws its own attribution control; ours is a static overlay
    // rendered by MiniMap so it can't be panned out of view.
    const layer = L.maplibreGL({
      style: styleUrl,
      attributionControl: false,
    });
    try {
      layer.addTo(map);
    } catch (err) {
      // No basemap, never no page (#322): without WebGL2 MapLibre throws
      // from inside the plugin's onAdd, after Leaflet has already taken the
      // layer and its move / zoom handlers — and the plugin's own onRemove
      // assumes a GL map exists. Take it back off with an onRemove that
      // only drops the container onAdd appended; the pins keep their map.
      console.warn("Basemap unavailable:", err);
      layer.onRemove = () => {
        layer.getContainer()?.remove();
        return layer;
      };
      map.removeLayer(layer);
      return;
    }
    // The basemap style names sprite images its sprite sheet doesn't carry
    // (`wood-pattern`, `circle-11`): MapLibre warns once per name on every
    // map page. Answer with a transparent pixel — what it draws anyway (#328).
    const gl = layer.getMaplibreMap();
    gl.on("styleimagemissing", (e: { id: string }) => {
      if (!gl.hasImage(e.id)) gl.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
    });
    return () => {
      map.removeLayer(layer);
    };
  }, [map, styleUrl]);

  return null;
}
