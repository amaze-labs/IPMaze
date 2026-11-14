/**
 * The few React bindings the maps need, written straight on Leaflet
 * (BSD-2-Clause). They replace `react-leaflet`, whose Hippocratic licence
 * isn't compatible with the AGPL (THIRD-PARTY-NOTICES.md).
 *
 * Same contract as the react-leaflet pieces they stand for: `LeafletMap`
 * reads its options once, on mount (like MapContainer) and hands the map to
 * its children through context; a marker or a line is made once, then only
 * its position / icon / points / style follow the props — Leaflet reads a
 * marker's `title`, `alt`, `interactive` and `keyboard`, and a path's
 * `className` and `interactive`, only when the layer is made, so give the
 * component a new `key` to change one of those.
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import L from "leaflet";

const MapContext = createContext<L.Map | null>(null);

/** The map this component is drawn in. Only inside a `LeafletMap`. */
export function useLeafletMap(): L.Map {
  const map = useContext(MapContext);
  if (!map) throw new Error("useLeafletMap: not inside a LeafletMap");
  return map;
}

export function LeafletMap({
  center,
  zoom,
  options,
  className,
  onMap,
  children,
}: {
  center: [number, number];
  zoom: number;
  /** Leaflet map options, read once, on mount. */
  options?: L.MapOptions;
  className?: string;
  /** Called with the map once it exists, and with null when it is removed. */
  onMap?: (map: L.Map | null) => void;
  children?: ReactNode;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const onMapRef = useRef(onMap);
  onMapRef.current = onMap;

  useEffect(() => {
    const m = L.map(el.current!, { ...options, center, zoom });
    setMap(m);
    onMapRef.current?.(m);
    return () => {
      onMapRef.current?.(null);
      setMap(null);
      m.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once, like MapContainer
  }, []);

  return (
    <div ref={el} className={className}>
      {map && <MapContext.Provider value={map}>{children}</MapContext.Provider>}
    </div>
  );
}

export function LeafletMarker({
  position,
  icon,
  title,
  alt,
  interactive = true,
  keyboard = true,
  onClick,
}: {
  position: [number, number];
  icon: L.Icon | L.DivIcon;
  title?: string;
  alt?: string;
  interactive?: boolean;
  keyboard?: boolean;
  onClick?: () => void;
}) {
  const map = useLeafletMap();
  const [marker, setMarker] = useState<L.Marker | null>(null);
  const click = useRef(onClick);
  click.current = onClick;
  const [lat, lng] = position;

  useEffect(() => {
    const m = L.marker([lat, lng], { icon, title, alt, interactive, keyboard }).addTo(map);
    m.on("click", () => click.current?.());
    setMarker(m);
    return () => {
      m.remove();
      setMarker(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- made once; position and icon follow below
  }, [map]);

  useEffect(() => {
    marker?.setLatLng([lat, lng]);
  }, [marker, lat, lng]);

  useEffect(() => {
    if (marker && marker.options.icon !== icon) marker.setIcon(icon);
  }, [marker, icon]);

  return null;
}

export function LeafletPolyline({
  positions,
  pathOptions,
}: {
  positions: [number, number][];
  pathOptions?: L.PolylineOptions;
}) {
  const map = useLeafletMap();
  const [line, setLine] = useState<L.Polyline | null>(null);
  const points = JSON.stringify(positions);
  const style = JSON.stringify(pathOptions ?? {});

  useEffect(() => {
    const l = L.polyline(positions, pathOptions).addTo(map);
    setLine(l);
    return () => {
      l.remove();
      setLine(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- made once; points and style follow below
  }, [map]);

  useEffect(() => {
    line?.setLatLngs(JSON.parse(points));
  }, [line, points]);

  useEffect(() => {
    line?.setStyle(JSON.parse(style));
  }, [line, style]);

  return null;
}
