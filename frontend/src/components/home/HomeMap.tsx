/**
 * The Home's map of sites (#239): the same OpenFreeMap basemap as MiniMap,
 * but explorable (drag, zoom buttons, pinch, double-click — no scroll-wheel,
 * the page scrolls under it). A pin per site with its emoji, a solid line
 * per site VPN, a dashed one per overlay link. Nothing is coloured by state:
 * the page shows what is recorded, not health we don't track.
 *
 * Lazy-loaded (Leaflet + MapLibre), like MiniMap.
 */
import { Fragment, useEffect, useMemo, useState } from "react";
import { MapContainer, Marker, Polyline } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useNavigate } from "react-router-dom";
import { Minus, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { DARK_STYLE, LIGHT_STYLE, MapAttribution } from "@/components/map/MiniMap";
import { MapLibreTileLayer } from "@/components/map/MapLibreTileLayer";
import { eyebrow } from "@/components/common/Section";
import { useTheme } from "@/theme/ThemeContext";
import { cn } from "@/lib/utils";
import i18n from "@/i18n";
import type { SiteColor } from "@/api/schemas";
import { siteColorVar } from "@/components/common/SiteBand";

export interface MapSite {
  id: string;
  name: string;
  emoji: string | null;
  lat: number;
  lon: number;
  hosts: number | null;
  networks: number | null;
  color: SiteColor | null;
}

/** A line between two sites: a site VPN (with its endpoints) or an overlay. */
export interface MapLink {
  a: string;
  b: string;
  /** "ip_a ↔ ip_b" for a VPN; null for an overlay. */
  label: string | null;
}

export interface HomeMapProps {
  sites: MapSite[];
  vpns: MapLink[];
  overlays: MapLink[];
  hosts: number | null;
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// lucide MapPin, for a site without an emoji.
const PIN_GLYPH =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></svg>';

function pinIcon(s: MapSite): L.DivIcon {
  const counts =
    s.hosts != null && s.networks != null
      ? `<span class="max-sm:hidden font-mono font-normal text-default-500"> · ${esc(i18n.t("common:counts.hosts", { count: s.hosts }))} · ${esc(i18n.t("home:map.nets", { count: s.networks }))}</span>`
      : "";
  return L.divIcon({
    className: "ipmaze-marker",
    iconSize: [36, 36],
    iconAnchor: [18, 18],
    html:
      // The ring is the site's colour (#247), the one mark it has here.
      `<div class="relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border-2 bg-content1 text-base text-default-500 shadow-md" style="border-color:${siteColorVar(s.color)}">` +
      (s.emoji ? `<span aria-hidden="true">${esc(s.emoji)}</span>` : PIN_GLYPH) +
      `<span class="absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap rounded-md bg-content1/90 px-1.5 py-0.5 text-[11px] font-semibold text-foreground shadow-sm">` +
      `${esc(s.name)}${counts}</span></div>`,
  });
}

function vpnLabelIcon(label: string): L.DivIcon {
  return L.divIcon({
    className: "ipmaze-marker",
    iconSize: [0, 0],
    html:
      `<span class="absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-md border border-foreground/10 bg-content1/90 px-1.5 py-0.5 text-[10.5px] text-default-500">` +
      `VPN<span class="max-sm:hidden font-mono"> · ${esc(label)}</span></span>`,
  });
}

/** `A · B · C · +N` past three. */
function namesLine(names: string[]): string {
  return names.length <= 3 ? names.join(" · ") : `${names.slice(0, 3).join(" · ")} · +${names.length - 3}`;
}

export function HomeMap({ sites, vpns, overlays, hosts }: HomeMapProps) {
  const { t } = useTranslation(["home", "common"]);
  const { isDark } = useTheme();
  const navigate = useNavigate();
  const [map, setMap] = useState<L.Map | null>(null);
  const byId = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);

  // Leaflet sizes itself once, on mount; the box settles after that (lazy
  // chunk, fonts, the sidebar), and MapLibre's canvas would keep the first size.
  useEffect(() => {
    if (!map) return;
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(map.getContainer());
    return () => ro.disconnect();
  }, [map]);

  // Fit every site, leaving room for the card top-left; one place (one site,
  // or all on the same spot) gets a fixed zoom instead of a max-zoom fit.
  const coords = sites.map((s) => `${s.lat},${s.lon}`).join(";");
  useEffect(() => {
    if (!map || sites.length === 0) return;
    const bounds = L.latLngBounds(sites.map((s) => [s.lat, s.lon] as [number, number]));
    if (bounds.getNorthEast().equals(bounds.getSouthWest())) {
      map.setView(bounds.getCenter(), 11, { animate: false });
      return;
    }
    const phone = map.getSize().x < 640;
    map.fitBounds(bounds, {
      paddingTopLeft: phone ? [40, 110] : [280, 70],
      paddingBottomRight: [60, 60],
      maxZoom: 13,
      // An animated first fit races MapLibre's style load: the GL canvas kept
      // the frame it drew mid-animation (one tile, off-centre) until the next move.
      animate: false,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `coords` is the sites' positions
  }, [map, coords]);

  const line = (l: MapLink) => {
    const a = byId.get(l.a);
    const b = byId.get(l.b);
    return a && b ? ([[a.lat, a.lon], [b.lat, b.lon]] as [number, number][]) : null;
  };

  const names = sites.map((s) => (s.emoji ? `${s.emoji} ${s.name}` : s.name));
  const btn =
    "flex h-8 w-8 items-center justify-center text-default-500 hover:bg-content2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60";

  return (
    <div className="relative isolate z-0 h-full w-full">
      <MapContainer
        ref={setMap}
        center={[sites[0]?.lat ?? 0, sites[0]?.lon ?? 0]}
        zoom={4}
        zoomControl={false}
        scrollWheelZoom={false}
        attributionControl={false}
        className="h-full w-full"
      >
        <MapLibreTileLayer styleUrl={isDark ? DARK_STYLE : LIGHT_STYLE} />
        {overlays.map((l) => {
          const pts = line(l);
          return pts && (
            <Polyline
              key={`o-${l.a}-${l.b}`}
              positions={pts}
              pathOptions={{ className: "stroke-default-500", weight: 2, dashArray: "6 6", interactive: false }}
            />
          );
        })}
        {vpns.map((l, i) => {
          const pts = line(l);
          if (!pts) return null;
          const mid: [number, number] = [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2];
          return (
            <Fragment key={`v-${i}`}>
              <Polyline
                positions={pts}
                pathOptions={{ className: "stroke-default-500", weight: 2, interactive: false }}
              />
              <Marker position={mid} icon={vpnLabelIcon(l.label ?? "")} interactive={false} keyboard={false} />
            </Fragment>
          );
        })}
        {sites.map((s) => (
          <Marker
            key={s.id}
            position={[s.lat, s.lon]}
            icon={pinIcon(s)}
            title={s.name}
            alt={s.name}
            eventHandlers={{ click: () => navigate(`/sites/${s.id}`) }}
          />
        ))}
      </MapContainer>

      <div className={cn("absolute left-3 top-3 z-[3] max-w-[min(260px,calc(100%-4rem))] rounded-2xl border border-foreground/[0.08] bg-content1/90 px-3.5 py-2.5 shadow-md backdrop-blur")}>
        <p className={eyebrow}>{t("map.yourNetwork")}</p>
        <p className="mt-1 truncate text-sm font-semibold" title={names.join(" · ")}>
          {namesLine(names)}
        </p>
        <p className="mt-0.5 text-xs text-default-400">
          {t("common:counts.sites", { count: sites.length })} · {t("counters.siteVpns", { count: vpns.length })}
          {hosts != null && <> · {t("common:counts.hosts", { count: hosts })}</>}
        </p>
      </div>

      <div className="absolute right-3 top-3 z-[3] flex flex-col overflow-hidden rounded-xl border border-foreground/[0.08] bg-content1/90 shadow-md">
        <button type="button" aria-label={t("map.zoomIn")} className={btn} onClick={() => map?.zoomIn()}>
          <Plus size={15} />
        </button>
        <button type="button" aria-label={t("map.zoomOut")} className={cn(btn, "border-t border-foreground/[0.08]")} onClick={() => map?.zoomOut()}>
          <Minus size={15} />
        </button>
      </div>

      {(vpns.length > 0 || overlays.length > 0) && (
        <div className="absolute bottom-5 left-3 z-[3] flex gap-3 rounded-lg bg-content1/90 px-2.5 py-1.5 text-[11px] text-default-500 shadow-sm">
          {vpns.length > 0 && (
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="w-5 border-t-2 border-default-500" /> {t("map.legendVpn")}
            </span>
          )}
          {overlays.length > 0 && (
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="w-5 border-t-2 border-dashed border-default-500" /> {t("map.legendOverlay")}
            </span>
          )}
        </div>
      )}

      <MapAttribution className="right-1 rounded-sm bg-content1/70 px-1" />
    </div>
  );
}
