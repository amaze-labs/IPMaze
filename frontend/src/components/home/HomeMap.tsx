/**
 * The Home's map of sites (#239): the same OpenFreeMap basemap as MiniMap,
 * but explorable (drag, zoom buttons, pinch, double-click — no scroll-wheel,
 * the page scrolls under it). A pin per site with its emoji, a solid line
 * per site VPN, a dashed one per overlay link — straight when clear, else an
 * arc around the pins and lines in the way (#355, `lib/mapRoutes.ts`).
 * Nothing is coloured by state:
 * the page shows what is recorded, not health we don't track.
 *
 * Sites close together stay readable (#339, rules in `lib/mapGroups.ts`):
 * pins that touch AND are neighbours on the ground are one group marker, a
 * label takes the free side, a VPN label shortens to "VPN" where it would
 * cover something. When some sites are neighbours and others far away, the
 * card has a switch: "All sites", where the map starts (#526), and "Nearby",
 * the busiest neighbours with the rest as pills on the edge; the choice is
 * kept in `ipmaze.home.mapView`.
 *
 * Lazy-loaded (Leaflet + MapLibre), like MiniMap.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Minus, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { DARK_STYLE, LIGHT_STYLE, MapAttribution } from "@/components/map/MiniMap";
import { MapLibreTileLayer } from "@/components/map/MapLibreTileLayer";
import { LeafletMap, LeafletMarker, LeafletPolyline } from "@/components/map/leaflet";
import { eyebrow } from "@/components/common/Section";
import { useTheme } from "@/theme/ThemeContext";
import { cn } from "@/lib/utils";
import { usePersistedChoice } from "@/lib/usePersistedChoice";
import {
  edgePills,
  focusSites,
  groupSites,
  obstacles,
  overlap,
  placeLabels,
  type Box,
  type EdgePill,
  type Km,
  type LabelSide,
  type SitePoint,
} from "@/lib/mapGroups";
import i18n, { locale } from "@/i18n";
import type { SiteColor } from "@/api/schemas";
import { siteColorVar } from "@/components/common/SiteBand";
import { routeLinks } from "@/lib/mapRoutes";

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

// Where a marker's label sits (#339): `placeLabels` picks the side.
const LABEL_SIDE: Record<LabelSide, string> = {
  below: "left-1/2 top-full mt-1 -translate-x-1/2",
  above: "left-1/2 bottom-full mb-1 -translate-x-1/2",
  right: "left-full top-1/2 ml-1 -translate-y-1/2",
  left: "right-full top-1/2 mr-1 -translate-y-1/2",
};
const LABEL = "absolute whitespace-nowrap rounded-md bg-content1/90 px-1.5 py-0.5 text-[11px] font-semibold text-foreground shadow-sm";
const COUNTS = "max-sm:hidden font-mono font-normal text-default-500";

/** A label's size on screen, estimated (11 px text: ~6.6 px a character). */
const labelSize = (text: string) => ({ w: text.length * 6.6 + 14, h: 20 });

function siteCounts(s: MapSite): string {
  return s.hosts != null && s.networks != null
    ? ` · ${i18n.t("common:counts.hosts", { count: s.hosts })} · ${i18n.t("home:map.nets", { count: s.networks })}`
    : "";
}

function pinIcon(s: MapSite, side: LabelSide): L.DivIcon {
  const counts = siteCounts(s);
  return L.divIcon({
    className: "ipmaze-marker",
    iconSize: [36, 36],
    iconAnchor: [18, 18],
    html:
      // The ring is the site's colour (#247), the one mark it has here.
      `<div class="relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border-2 bg-content1 text-base text-default-500 shadow-md" style="border-color:${siteColorVar(s.color)}">` +
      (s.emoji ? `<span aria-hidden="true">${esc(s.emoji)}</span>` : PIN_GLYPH) +
      `<span class="${LABEL} ${LABEL_SIDE[side]}">` +
      `${esc(s.name)}${counts && `<span class="${COUNTS}">${esc(counts)}</span>`}</span></div>`,
  });
}

/** Sites with more than one name: `A, B +N`, busiest first. */
function groupName(members: MapSite[]): string {
  const names = members.slice(0, 2).map((s) => (s.emoji ? `${s.emoji} ${s.name}` : s.name));
  const rest = members.length - names.length;
  return rest > 0 ? i18n.t("home:map.namesAndMore", { names: names.join(", "), n: rest }) : names.join(", ");
}

function groupHosts(members: MapSite[]): string {
  const known = members.filter((s) => s.hosts != null);
  return known.length ? ` · ${i18n.t("common:counts.hosts", { count: known.reduce((n, s) => n + (s.hosts ?? 0), 0) })}` : "";
}

/**
 * Sites close together, as one marker (#339): their count, inside a ring split
 * into the members' pin colours — the pin ring, nothing new (#247).
 */
function groupIcon(members: MapSite[], side: LabelSide): L.DivIcon {
  const step = 100 / members.length;
  const ring = members.map((s, i) => `${siteColorVar(s.color)} ${i * step}% ${(i + 1) * step}%`).join(", ");
  const hosts = groupHosts(members);
  return L.divIcon({
    className: "ipmaze-marker",
    iconSize: [42, 42],
    iconAnchor: [21, 21],
    html:
      `<div class="relative h-[42px] w-[42px] cursor-pointer rounded-full p-[3px] shadow-md" style="background:conic-gradient(${ring})">` +
      `<div class="flex h-full w-full items-center justify-center rounded-full bg-content1 font-mono text-sm font-semibold text-foreground">${members.length}</div>` +
      `<span class="${LABEL} ${LABEL_SIDE[side]}">${esc(groupName(members))}${hosts && `<span class="${COUNTS}">${esc(hosts)}</span>`}</span></div>`,
  });
}

/** A VPN's label: in full when it fits on its line, else just "VPN", the
 *  endpoints in the tooltip (#339). `count` > 1 for the VPNs between two groups. */
function vpnLabelIcon(label: string, full: boolean, count: number): L.DivIcon {
  const head = count > 1 ? i18n.t("home:map.vpnCount", { count }) : "VPN";
  return L.divIcon({
    className: "ipmaze-marker",
    iconSize: [0, 0],
    html:
      `<span class="absolute -translate-x-1/2 -translate-y-1/2 cursor-default whitespace-nowrap rounded-md border border-foreground/10 bg-content1/90 px-1.5 py-0.5 text-[10.5px] text-default-500">` +
      `${esc(head)}${full ? `<span class="max-sm:hidden font-mono"> · ${esc(label)}</span>` : ""}</span>`,
  });
}

/** A VPN label wants about this much line to sit on (`VPN · a ↔ b`). */
const VPN_LABEL_PX = 220;

const kmBetween: Km = (a, b) => L.latLng(a.lat, a.lon).distanceTo(L.latLng(b.lat, b.lon)) / 1000;

/** Fit the map on some sites, leaving room for the card top-left (and its
 *  view switch); one place (one site, or all on the same spot) gets a fixed
 *  zoom instead of a max-zoom fit. */
function fitSites(map: L.Map, list: { lat: number; lon: number }[], animate: boolean) {
  if (list.length === 0) return;
  const bounds = L.latLngBounds(list.map((s) => [s.lat, s.lon] as [number, number]));
  if (bounds.getNorthEast().equals(bounds.getSouthWest())) {
    map.setView(bounds.getCenter(), Math.max(map.getZoom(), 11), { animate });
    return;
  }
  const phone = map.getSize().x < 640;
  map.fitBounds(bounds, {
    paddingTopLeft: phone ? [40, 140] : [280, 70],
    paddingBottomRight: [60, 60],
    maxZoom: 13,
    animate,
  });
}

// All sites first: the map starts on every site (#526), Nearby is the zoom-in.
const MAP_VIEWS = ["all", "nearby"] as const;

/** A pill's anchor on its edge: it hangs inside the map from the point. */
const EDGE_ANCHOR: Record<EdgePill["edge"], string> = {
  top: "-translate-x-1/2",
  bottom: "-translate-x-1/2 -translate-y-full",
  left: "-translate-y-1/2",
  right: "-translate-x-full -translate-y-1/2",
};

/** Keep a pill clear of the card, the zoom buttons, the legend and the
 *  credits — and slide it along its edge off any marker or label it would
 *  cover (`taken`), when a free spot is near. */
function placePill(p: EdgePill, w: number, h: number, pw: number, taken: Box[]): { x: number; y: number } {
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  const along = p.edge === "top" || p.edge === "bottom";
  const [lo, hi] =
    p.edge === "top" ? [320, w - 90] : p.edge === "bottom" ? [220, w - 170] : p.edge === "left" ? [160, h - 70] : [100, h - 50];
  const at = (v: number) => (along ? { x: clamp(v, lo, hi), y: p.y } : { x: p.x, y: clamp(v, lo, hi) });
  const box = ({ x, y }: { x: number; y: number }): Box => {
    const ph = 28;
    const x0 = p.edge === "right" ? x - pw : along ? x - pw / 2 : x;
    const y0 = p.edge === "bottom" ? y - ph : along ? y : y - ph / 2;
    return { x0, y0, x1: x0 + pw, y1: y0 + ph };
  };
  const start = along ? p.x : p.y;
  for (const d of [0, 60, -60, 120, -120, 180, -180, 240, -240]) {
    const spot = at(start + d);
    if (!taken.some((o) => overlap(box(spot), o))) return spot;
  }
  return at(start);
}

/** Where the phone's "N sites out of view" button goes (its top-left): the
 *  first spot, from the bottom centre outwards and upwards, that covers no
 *  pin, label, card, zoom, legend or credits (`taken`). A fixed spot sat on
 *  a site's pin whenever the fit left one at the bottom. */
function placeOutOfView(w: number, h: number, bw: number, bh: number, taken: Box[]): { x: number; y: number } {
  const free = (x: number, y: number) => !taken.some((o) => overlap({ x0: x - 4, y0: y - 4, x1: x + bw + 4, y1: y + bh + 4 }, o));
  const centre = (w - bw) / 2;
  const xs = [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150].map((d) => Math.min(Math.max(centre + d, 8), Math.max(8, w - bw - 8)));
  for (let y = h - 30 - bh; y >= 8; y -= 30) for (const x of xs) if (free(x, y)) return { x, y };
  return { x: centre, y: h - 30 - bh };
}

/** An element's box inside the map, container px (null before it renders). */
function boxOf(el: HTMLElement | null): Box | null {
  return el ? { x0: el.offsetLeft, y0: el.offsetTop, x1: el.offsetLeft + el.offsetWidth, y1: el.offsetTop + el.offsetHeight } : null;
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
  // The card and the legend, so the phone's out-of-view button keeps off them.
  const cardRef = useRef<HTMLDivElement>(null);
  const legendRef = useRef<HTMLDivElement>(null);
  const byId = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);

  // Leaflet sizes itself once, on mount; the box settles after that (lazy
  // chunk, fonts, the sidebar), and MapLibre's canvas would keep the first size.
  useEffect(() => {
    if (!map) return;
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(map.getContainer());
    return () => ro.disconnect();
  }, [map]);

  // The neighbours holding the most hosts, when some sites are neighbours and
  // others far away (#339): what Nearby shows. The map starts on every site
  // (#526) unless the viewer picked Nearby.
  const coords = sites.map((s) => `${s.lat},${s.lon}`).join(";");
  const hostCounts = sites.map((s) => s.hosts ?? 0).join(",");
  const focus = useMemo(
    () => focusSites(sites.map((s) => ({ id: s.id, lat: s.lat, lon: s.lon, hosts: s.hosts ?? 0 })), kmBetween),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `coords` and `hostCounts` are what it reads
    [coords, hostCounts]
  );
  const [viewChoice, setViewChoice] = usePersistedChoice("ipmaze.home.mapView", MAP_VIEWS, "all");
  const view = focus ? viewChoice : "all";

  // Groups, label sides and pills depend on the zoom and the view: recomputed
  // after every move. Declared before the fit below, so the fit's own move
  // already finds the listener.
  const [moves, setMoves] = useState(0);
  useEffect(() => {
    if (!map) return;
    const bump = () => setMoves((n) => n + 1);
    map.on("zoomend moveend resize", bump);
    return () => {
      map.off("zoomend moveend resize", bump);
    };
  }, [map]);

  useEffect(() => {
    if (!map || sites.length === 0) return;
    // An animated first fit races MapLibre's style load: the GL canvas kept
    // the frame it drew mid-animation (one tile, off-centre) until the next move.
    fitSites(map, view === "nearby" && focus ? sites.filter((s) => focus.has(s.id)) : sites, false);
    setMoves((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `coords` is the sites' positions
  }, [map, coords, view, focus]);

  const layout = useMemo(() => {
    if (!map) return null;
    const size = map.getSize();
    const points: SitePoint[] = sites.map((s) => {
      const p = map.latLngToContainerPoint([s.lat, s.lon]);
      return { id: s.id, lat: s.lat, lon: s.lon, x: p.x, y: p.y, hosts: s.hosts ?? 0 };
    });
    const mean = (g: SitePoint[], k: "lat" | "lon" | "x" | "y") => g.reduce((n, p) => n + p[k], 0) / g.length;
    const nodes = groupSites(points, kmBetween).map((g) => ({
      key: g.map((p) => p.id).join("|"),
      members: g.map((p) => byId.get(p.id)!),
      lat: mean(g, "lat"),
      lon: mean(g, "lon"),
      x: mean(g, "x"),
      y: mean(g, "y"),
      hosts: g.reduce((n, p) => n + p.hosts, 0),
    }));
    const items = nodes.map((n) => {
      const one = n.members.length === 1;
      const text = one ? n.members[0].name + siteCounts(n.members[0]) : groupName(n.members) + groupHosts(n.members);
      return { id: n.key, x: n.x, y: n.y, r: one ? 18 : 21, ...labelSize(text), hosts: n.hosts };
    });
    const sides = placeLabels(items);
    const taken = obstacles(items, sides);
    const bounds = map.getBounds();
    const outside = points.filter((p) => !bounds.contains([p.lat, p.lon]));
    const centre = map.getCenter();
    const pills = outside.length
      ? edgePills(outside, { x: size.x / 2, y: size.y / 2, lat: centre.lat, lon: centre.lng }, { w: size.x, h: size.y }, 14, kmBetween)
      : [];
    return { nodes, items, sides, taken, pills, outside: outside.length, w: size.x, h: size.y, phone: size.x < 640 };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `moves` is the trigger: the map changed under it
  }, [map, moves, sites, byId]);

  // Before the map exists, every site is its own node.
  const nodes = layout?.nodes ?? sites.map((s) => ({ key: s.id, members: [s], lat: s.lat, lon: s.lon, x: 0, y: 0, hosts: s.hosts ?? 0 }));
  const nodeOf = new Map<string, number>();
  nodes.forEach((n, i) => n.members.forEach((s) => nodeOf.set(s.id, i)));

  /** Links between two nodes, one line per pair; a link inside a node is not drawn. */
  const joined = (list: MapLink[]) => {
    const out = new Map<string, { a: number; b: number; links: MapLink[] }>();
    for (const l of list) {
      const a = nodeOf.get(l.a);
      const b = nodeOf.get(l.b);
      if (a == null || b == null || a === b) continue;
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      out.set(key, { a, b, links: [...(out.get(key)?.links ?? []), l] });
    }
    return [...out.entries()].map(([key, j]) => ({ key, ...j }));
  };
  const vpnPairs = joined(vpns);
  const overlayPairs = joined(overlays);
  // Straight where that is clear, else an arc around the pins and the lines
  // already drawn (#355): VPNs first, so they stay the straightest.
  const routes = layout
    ? routeLinks(
        [...vpnPairs, ...overlayPairs],
        layout.nodes.map((n, i) => ({ x: n.x, y: n.y, r: layout.items[i].r }))
      )
    : null;
  const toLatLng = (p: { x: number; y: number }): [number, number] => {
    const ll = map!.containerPointToLatLng([p.x, p.y]);
    return [ll.lat, ll.lng];
  };
  const drawn = (j: { a: number; b: number }, k: number) => {
    const route = routes?.[k];
    const ends: [number, number][] = [
      [nodes[j.a].lat, nodes[j.a].lon],
      [nodes[j.b].lat, nodes[j.b].lon],
    ];
    if (!route || !map) {
      return { pts: ends, px: Infinity, mid: { x: 0, y: 0 }, midLatLng: [(ends[0][0] + ends[1][0]) / 2, (ends[0][1] + ends[1][1]) / 2] as [number, number] };
    }
    // An arc keeps its real ends: the screen points only bend the middle.
    const pts = route.bend === 0 ? ends : [ends[0], ...route.pts.slice(1, -1).map(toLatLng), ends[1]];
    return {
      pts,
      px: Math.hypot(nodes[j.a].x - nodes[j.b].x, nodes[j.a].y - nodes[j.b].y),
      mid: route.mid,
      midLatLng: toLatLng(route.mid),
    };
  };
  const vpnLines = vpnPairs.map((j, k) => ({ ...j, ...drawn(j, k) }));
  const overlayLines = overlayPairs.map((j, k) => ({ ...j, ...drawn(j, vpnPairs.length + k) }));
  // A VPN label in full only on a line long enough for it AND where it covers
  // no marker, no site label and no VPN label drawn before it; else "VPN";
  // where even that covers something, no label (the line says it).
  const vpnTaken: Box[] = [...(layout?.taken ?? [])];
  const vpnLabel = (text: string, px: number, mid: { x: number; y: number }): "full" | "short" | null => {
    if (!layout) return "full";
    const tries: ["full" | "short", string][] = px >= VPN_LABEL_PX ? [["full", `VPN · ${text}`], ["short", "VPN ·"]] : [["short", "VPN ·"]];
    for (const [kind, sample] of tries) {
      const { w, h } = labelSize(sample);
      const box = { x0: mid.x - w / 2, y0: mid.y - h / 2, x1: mid.x + w / 2, y1: mid.y + h / 2 };
      if (vpnTaken.some((o) => overlap(box, o))) continue;
      vpnTaken.push(box);
      return kind;
    }
    return null;
  };
  const siteName = (id: string) => byId.get(id)?.name ?? "";
  const nameOf = (s: MapSite) => (s.emoji ? `${s.emoji} ${s.name}` : s.name);
  const kmText = (km: number) => t("map.km", { km: Math.round(km).toLocaleString(locale()) });

  // The card names the busiest sites first: past three, the rest are "+N".
  const names = [...sites].sort((a, b) => (b.hosts ?? 0) - (a.hosts ?? 0)).map(nameOf);
  const btn =
    "flex h-8 w-8 items-center justify-center text-default-500 hover:bg-content2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60";

  return (
    <div className="relative isolate z-0 h-full w-full">
      <LeafletMap
        onMap={setMap}
        center={[sites[0]?.lat ?? 0, sites[0]?.lon ?? 0]}
        zoom={4}
        options={{ zoomControl: false, scrollWheelZoom: false, attributionControl: false }}
        className="h-full w-full"
      >
        <MapLibreTileLayer styleUrl={isDark ? DARK_STYLE : LIGHT_STYLE} />
        {overlayLines.map((j) => (
          <LeafletPolyline
            key={`o-${j.key}`}
            positions={j.pts}
            pathOptions={{ className: "stroke-default-500", weight: 2, dashArray: "6 6", interactive: false }}
          />
        ))}
        {vpnLines.map((j) => {
          // The label sits halfway along the line, where the collision check put it.
          const mid = j.midLatLng;
          const kind = vpnLabel(j.links.length === 1 ? (j.links[0].label ?? "") : "", j.links.length === 1 ? j.px : 0, j.mid);
          const full = kind === "full";
          const tip = j.links
            .map((l) => `${siteName(l.a)} ↔ ${siteName(l.b)}${l.label ? ` · ${l.label}` : ""}`)
            .join("\n");
          return (
            <Fragment key={`v-${j.key}`}>
              <LeafletPolyline positions={j.pts} pathOptions={{ className: "stroke-default-500", weight: 2, interactive: false }} />
              {kind && (
                <LeafletMarker
                  // `interactive` and `title` are read only when a marker is made: a
                  // label that flips between full and short is a new marker.
                  key={kind}
                  position={mid}
                  icon={vpnLabelIcon(j.links[0].label ?? "", full, j.links.length)}
                  // Shortened, the label keeps its endpoints in the tooltip — so it takes the pointer.
                  interactive={!full}
                  title={full ? undefined : tip}
                  keyboard={false}
                />
              )}
            </Fragment>
          );
        })}
        {nodes.map((n) => {
          const side = layout?.sides.get(n.key) ?? "below";
          if (n.members.length === 1) {
            const s = n.members[0];
            return (
              <LeafletMarker
                key={n.key}
                position={[s.lat, s.lon]}
                icon={pinIcon(s, side)}
                title={s.name}
                alt={s.name}
                onClick={() => navigate(`/sites/${s.id}`)}
              />
            );
          }
          return (
            <LeafletMarker
              key={n.key}
              position={[n.lat, n.lon]}
              icon={groupIcon(n.members, side)}
              title={n.members.map((s) => nameOf(s) + siteCounts(s)).join("\n")}
              onClick={() => map && fitSites(map, n.members, true)}
            />
          );
        })}
      </LeafletMap>

      {/* On a phone (#523) only the names: the counts line repeats the
          counters right above the map, and the full card hid a third of it. */}
      <div ref={cardRef} className="absolute left-3 top-3 z-[3] max-w-[min(260px,calc(100%-4rem))] rounded-2xl border border-foreground/[0.08] bg-content1/90 px-3.5 py-2.5 shadow-md backdrop-blur max-sm:left-2 max-sm:top-2 max-sm:rounded-xl max-sm:px-2.5 max-sm:py-1.5">
        <p className={cn(eyebrow, "max-sm:hidden")}>{t("map.yourNetwork")}</p>
        <p className="mt-1 truncate text-sm font-semibold max-sm:mt-0 max-sm:text-xs" title={names.join(" · ")}>
          {namesLine(names)}
        </p>
        <p className="mt-0.5 text-xs text-default-400 max-sm:hidden">
          {t("common:counts.sites", { count: sites.length })} · {t("counters.siteVpns", { count: vpns.length })}
          {hosts != null && <> · {t("common:counts.hosts", { count: hosts })}</>}
        </p>
        {focus && (
          <div className="mt-2 flex gap-0.5 rounded-lg border border-foreground/[0.06] bg-content2/80 p-0.5 text-[11px]">
            {MAP_VIEWS.map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => {
                  setViewChoice(v);
                  // Same view again: bring it back after a pan or a zoom.
                  if (v === view && map) fitSites(map, v === "nearby" ? sites.filter((s) => focus.has(s.id)) : sites, true);
                }}
                className={cn(
                  "flex-1 whitespace-nowrap rounded-md px-2 py-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60",
                  view === v ? "bg-content1 font-medium text-foreground shadow-sm" : "text-default-500 hover:text-foreground"
                )}
              >
                {v === "nearby" ? t("map.viewNearby", { n: focus.size }) : t("map.viewAll", { n: sites.length })}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* In Nearby the card's own "All sites" says the same: no second button. */}
      {layout &&
        layout.outside > 0 &&
        layout.phone &&
        !(focus && view === "nearby") &&
        (() => {
          const text = t("map.outOfView", { count: layout.outside });
          const fixed = [
            boxOf(cardRef.current),
            boxOf(legendRef.current),
            { x0: layout.w - 52, y0: 0, x1: layout.w, y1: 96 }, // zoom
            { x0: layout.w - 190, y0: layout.h - 24, x1: layout.w, y1: layout.h }, // credits
          ].filter((b): b is Box => b !== null);
          // Its size, estimated like a label's: the text, the arrow, the padding.
          const at = placeOutOfView(layout.w, layout.h, labelSize(text).w + 26, 30, [...layout.taken, ...fixed]);
          return (
            <button
              type="button"
              onClick={() => map && fitSites(map, sites, true)}
              style={{ left: at.x, top: at.y }}
              className="absolute z-[3] flex items-center gap-1.5 whitespace-nowrap rounded-full border border-foreground/[0.1] bg-content1/95 px-3 py-1.5 text-[11.5px] font-medium shadow-md"
            >
              {text}
              <ArrowRight size={12} aria-hidden className="text-default-500" />
            </button>
          );
        })()}
      {layout &&
        !layout.phone &&
        layout.pills.map((p) => {
          const members = p.ids.map((id) => byId.get(id)!);
          const name = nameOf(members[0]);
          const text = members.length > 1 ? t("map.namesAndMore", { names: name, n: members.length - 1 }) : name;
          // The arrow, the text, the distance: the pill's width, estimated like a label's.
          const at = placePill(p, layout.w, layout.h, labelSize(`${text} · ${kmText(p.km)}`).w + 28, layout.taken);
          return (
            <button
              key={p.ids.join("|")}
              type="button"
              aria-label={t("map.showSites", { names: members.map(nameOf).join(", ") })}
              title={members.map(nameOf).join("\n")}
              onClick={() => map && fitSites(map, members, true)}
              style={{ left: at.x, top: at.y }}
              className={cn(
                "absolute z-[3] flex items-center gap-1.5 whitespace-nowrap rounded-full border border-foreground/[0.1] bg-content1/95 py-1 pl-1 pr-2.5 text-[11.5px] font-semibold text-foreground shadow-md hover:border-foreground/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60",
                EDGE_ANCHOR[p.edge]
              )}
            >
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-content2 text-default-500">
                <ArrowRight size={12} aria-hidden style={{ transform: `rotate(${p.angle}deg)` }} />
              </span>
              {text}
              <span className="font-mono font-normal text-default-500">· {kmText(p.km)}</span>
            </button>
          );
        })}

      <div className="absolute right-3 top-3 z-[3] flex flex-col overflow-hidden rounded-xl border border-foreground/[0.08] bg-content1/90 shadow-md">
        <button type="button" aria-label={t("map.zoomIn")} className={btn} onClick={() => map?.zoomIn()}>
          <Plus size={15} />
        </button>
        <button type="button" aria-label={t("map.zoomOut")} className={cn(btn, "border-t border-foreground/[0.08]")} onClick={() => map?.zoomOut()}>
          <Minus size={15} />
        </button>
      </div>

      {(vpns.length > 0 || overlays.length > 0) && (
        <div ref={legendRef} className="absolute bottom-5 left-3 z-[3] flex gap-3 rounded-lg bg-content1/90 px-2.5 py-1.5 text-[11px] text-default-500 shadow-sm">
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
