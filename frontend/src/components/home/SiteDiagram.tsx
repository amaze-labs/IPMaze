/**
 * The Home's logical view of the sites (#572): one node per site and the
 * lines between them, with no geography — what shows while no site has a
 * position, and the other half of the Map / Logical switch once some have.
 * Same marks, lines, legend and card as the map: the ring is the site's
 * colour, a solid line a site VPN, a dashed one an overlay, nothing coloured
 * by state. A static drawing: the layout (`lib/siteDiagram.ts`) follows from
 * the sites, the links and the width.
 *
 * Its own lazy chunk, and nothing it imports may import Leaflet or MapLibre:
 * a workspace with no placed site never loads a map.
 */
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { MapPin } from "lucide-react";
import { useTranslation } from "react-i18next";

import { siteColorVar } from "@/components/common/SiteBand";
import { LinksLegend, SitesSummary, VPN_LABEL } from "@/components/home/siteMapParts";
import {
  joinLinks,
  labelSize,
  siteTotals,
  vpnHead,
  vpnLabelPicker,
  vpnTooltip,
  type MapLink,
  type MapSite,
} from "@/lib/homeSites";
import type { Box } from "@/lib/mapGroups";
import { routeLinks } from "@/lib/mapRoutes";
import { MARK_R, layoutDiagram } from "@/lib/siteDiagram";

/** A longer name is cut, and whole in its tooltip. */
const MAX_LABEL = 168;

/** Past this many lines (16 sites all linked to each other) none is bent: no
 *  bend finds a free way through them, and trying costs time at every width. */
const MAX_ROUTED = 120;

/** The totals on one line, or one each where a phone's column is too narrow. */
function totalLines(s: MapSite, phone: boolean): string[] {
  const totals = siteTotals(s);
  return phone || totals.length === 0 ? totals : [totals.join(" · ")];
}

export interface SiteDiagramProps {
  sites: MapSite[];
  vpns: MapLink[];
  overlays: MapLink[];
  hosts: number | null;
}

export function SiteDiagram({ sites, vpns, overlays, hosts }: SiteDiagramProps) {
  const { t } = useTranslation("home");
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const byId = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  const connections = useMemo(
    () =>
      [...vpns, ...overlays].flatMap((l) => {
        const [a, b] = [byId.get(l.a)?.name, byId.get(l.b)?.name];
        if (!a || !b || l.a === l.b) return [];
        const kind = l.label ? `${t("map.legendVpn")}, ${l.label}` : t("map.legendOverlay");
        return [t("map.linkItem", { a, b, kind })];
      }),
    [vpns, overlays, byId, t]
  );
  const phone = width < 640;
  const minHeight = phone ? 300 : 420;

  const drawing = useMemo(() => {
    if (width === 0) return null;
    const nodeOf = new Map(sites.map((s, i) => [s.id, i]));
    // VPNs first, so they get the straighter lines (as on the map).
    const vpnPairs = joinLinks(vpns, nodeOf);
    const pairs = [...vpnPairs, ...joinLinks(overlays, nodeOf)];
    // Three columns on a phone, whatever the names.
    const cap = Math.min(MAX_LABEL, width / 3 - 14);
    const nodes = sites.map((s) => ({
      w: Math.min(cap, Math.max(...[s.name, ...totalLines(s, phone)].map((line) => labelSize(line).w))),
    }));
    const top = phone ? 48 : 84;
    const bottom = vpns.length + overlays.length > 0 ? 44 : 12;
    // The gap, the name, the totals: on two lines on a phone.
    const labelH = phone ? 55 : 38;
    const layout = layoutDiagram(nodes, pairs, { width, minHeight, top, bottom, labelH });
    let { points, height } = layout;
    let routes = routeLinks(pairs, points.map((p) => ({ ...p, r: MARK_R })), {
      width,
      straight: pairs.length > MAX_ROUTED,
    });
    // An arc over the first row, or under the last, would run behind the card
    // or the legend: make room for it.
    const ys = routes.flatMap((r) => r.pts.map((p) => p.y));
    const down = Math.max(0, top - Math.min(top, ...ys));
    height += down + Math.max(0, Math.max(0, ...ys) - (height - bottom));
    if (down > 0) {
      const move = <P extends { x: number; y: number }>(p: P) => ({ ...p, y: p.y + down });
      points = points.map(move);
      routes = routes.map((r) => ({ ...r, pts: r.pts.map(move), mid: move(r.mid) }));
    }
    const taken: Box[] = points.flatMap((p, i) => [
      { x0: p.x - MARK_R, y0: p.y - MARK_R, x1: p.x + MARK_R, y1: p.y + MARK_R },
      { x0: p.x - nodes[i].w / 2, y0: p.y + MARK_R, x1: p.x + nodes[i].w / 2, y1: p.y + MARK_R + labelH },
    ]);
    // Nor may a VPN's label be cut by the sides.
    const pick = vpnLabelPicker([
      ...taken,
      { x0: -width, y0: 0, x1: 0, y1: height },
      { x0: width, y0: 0, x1: 2 * width, y1: height },
    ]);
    return {
      points,
      height,
      cap,
      lines: pairs.map((p, k) => {
        const vpn = k < vpnPairs.length;
        const { pts, mid } = routes[k];
        const px = Math.hypot(points[p.a].x - points[p.b].x, points[p.a].y - points[p.b].y);
        return { ...p, vpn, mid, d: `M${pts.map((q) => `${q.x} ${q.y}`).join("L")}`, label: vpn ? pick(p.links, phone ? 0 : px, mid) : null };
      }),
    };
  }, [width, minHeight, phone, sites, vpns, overlays]);

  return (
    <div
      ref={ref}
      role="group"
      aria-label={t("map.diagram")}
      className="relative isolate w-full overflow-hidden"
      style={{ height: drawing?.height ?? minHeight }}
    >
      {drawing && (
        <>
          <svg aria-hidden width={width} height={drawing.height} className="absolute inset-0 fill-none stroke-default-500 stroke-2">
            {drawing.lines.map((l) => (
              <path key={`${l.vpn ? "v" : "o"}-${l.key}`} d={l.d} strokeDasharray={l.vpn ? undefined : "6 6"} />
            ))}
          </svg>
          {drawing.lines.map(
            (l) =>
              l.label && (
                <span
                  key={l.key}
                  aria-hidden
                  className={VPN_LABEL}
                  style={{ left: l.mid.x, top: l.mid.y }}
                  title={l.label === "full" ? undefined : vpnTooltip(l.links, byId)}
                >
                  {vpnHead(l.links.length)}
                  {l.label === "full" && <span className="font-mono"> · {l.links[0].label}</span>}
                </span>
              )
          )}
          {/* The lines and their labels, for who can't see them. */}
          {connections.length > 0 && (
            <ul className="sr-only" aria-label={t("map.links")}>
              {connections.map((c, k) => (
                <li key={k}>{c}</li>
              ))}
            </ul>
          )}
          {sites.map((s, i) => {
            const p = drawing.points[i];
            return (
              <Link
                key={s.id}
                to={`/sites/${s.id}`}
                title={s.name}
                className="group absolute flex -translate-x-1/2 flex-col items-center gap-1 outline-none"
                style={{ left: p.x, top: p.y - MARK_R, maxWidth: drawing.cap }}
              >
                {/* The ring is the site's colour (#247), the one mark it has here. */}
                <span
                  aria-hidden
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 bg-content1 text-lg text-default-500 shadow-md group-hover:bg-content2 group-focus-visible:ring-2 group-focus-visible:ring-primary"
                  style={{ borderColor: siteColorVar(s.color) }}
                >
                  {s.emoji ?? <MapPin size={17} />}
                </span>
                <span className="flex max-w-full flex-col items-center rounded-md bg-content1/90 px-1.5 text-[11px] leading-[17px]">
                  <span className="max-w-full truncate font-semibold text-foreground">{s.name}</span>
                  {totalLines(s, phone).map((line) => (
                    <span key={line} className="max-w-full truncate font-mono text-[10px] text-default-500">
                      {line}
                    </span>
                  ))}
                </span>
              </Link>
            );
          })}
        </>
      )}
      <SitesSummary sites={sites} vpns={vpns} hosts={hosts} />
      <LinksLegend vpns={vpns.length > 0} overlays={overlays.length > 0} className="bottom-3" />
    </div>
  );
}
