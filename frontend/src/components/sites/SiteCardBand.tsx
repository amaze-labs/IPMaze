/**
 * The site card's photo band (spec §3.2): the site's photo, or — when it
 * has none — a neutral map-like placeholder drawn around a pin, carrying
 * ONE chip: how fresh the speedtest report is.
 *
 * The placeholder is self-contained on purpose: a real tile would put a
 * network request (and a tile server's terms) in every card. It is
 * deterministic per coordinate, so a site always gets the same crop.
 */
import { memo } from "react";

import type { Site } from "@/api/schemas";
import { speedtestAge } from "@/lib/siteFormat";
import { cn } from "@/lib/utils";

/** `image_base64` is RAW base64 (no `data:` prefix): rebuild the URL. The
 *  MIME type comes from the payload's magic bytes; JPEG otherwise. */
export function siteImageSrc(base64: string | null | undefined): string | null {
  if (!base64) return null;
  const mime = base64.startsWith("iVBOR")
    ? "image/png"
    : base64.startsWith("R0lG")
      ? "image/gif"
      : base64.startsWith("UklG")
        ? "image/webp"
        : "image/jpeg";
  return `data:${mime};base64,${base64}`;
}

/** Small seeded PRNG (mulberry32): same coordinates, same drawing. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedOf(lat: number, lon: number): number {
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return h;
}

const W = 400;
const H = 120;

/** A road: enters on one edge, wanders, leaves on another. */
function road(r: () => number): string {
  const vertical = r() < 0.5;
  const pts: string[] = [];
  const steps = 4;
  let a = (vertical ? W : H) * (0.1 + r() * 0.8);
  for (let i = 0; i <= steps; i++) {
    const b = ((vertical ? H : W) * i) / steps;
    a += (r() - 0.5) * (vertical ? 70 : 30);
    pts.push(vertical ? `${a.toFixed(1)},${b.toFixed(1)}` : `${b.toFixed(1)},${a.toFixed(1)}`);
  }
  return pts.join(" ");
}

/** A lake: a lumpy closed polygon somewhere off the pin. */
function lake(r: () => number): string {
  const cx = r() < 0.5 ? 40 + r() * 90 : 270 + r() * 90;
  const cy = 20 + r() * 80;
  const rx = 22 + r() * 30;
  const ry = 12 + r() * 16;
  const n = 9;
  const pts: string[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const k = 0.75 + r() * 0.45;
    pts.push(`${(cx + Math.cos(t) * rx * k).toFixed(1)},${(cy + Math.sin(t) * ry * k).toFixed(1)}`);
  }
  return pts.join(" ");
}

const MapPlaceholder = memo(function MapPlaceholder({ lat, lon }: { lat: number; lon: number }) {
  const r = rng(seedOf(lat, lon));
  const water = lake(r);
  const roads = [road(r), road(r), road(r)];
  const border = road(r);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="xMidYMid slice"
      aria-hidden
      className="absolute inset-0 h-full w-full"
    >
      <rect width={W} height={H} className="fill-content2" />
      <polygon points={water} className="fill-secondary/15 stroke-secondary/35" strokeWidth={0.8} />
      <g fill="none" strokeLinecap="round" strokeLinejoin="round" className="stroke-default-300">
        {roads.map((p, i) => (
          <polyline key={i} points={p} strokeWidth={i === 0 ? 3 : 2} />
        ))}
      </g>
      <polyline points={border} fill="none" strokeWidth={1} strokeDasharray="4 3" className="stroke-default-400/50" />
      <circle cx={W / 2} cy={H / 2} r={14} className="fill-primary/20" />
      <circle cx={W / 2} cy={H / 2} r={6} strokeWidth={2} className="fill-primary stroke-content2" />
    </svg>
  );
});

const DOT = {
  fresh: "bg-success",
  stale: "bg-warning",
  none: "border-[1.5px] border-default-400 bg-transparent",
} as const;

export function SiteCardBand({ site, now }: { site: Site; now: number }) {
  const src = siteImageSrc(site.image_base64);
  const age = speedtestAge(site, now);
  const label =
    age.tone === "none" ? "No agent" : age.label === "just now" ? "Reported just now" : `Reported ${age.label} ago`;
  const title =
    age.tone === "none"
      ? "The speedtest agent has never reported for this site"
      : `Latest speedtest ${age.label === "just now" ? "just now" : `${age.label} ago`}` +
        (age.tone === "stale" ? " — older than 2 h" : "");

  return (
    <div className="relative h-24 shrink-0 overflow-hidden border-b border-foreground/[0.08] bg-content2">
      {src ? (
        <img src={src} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        <MapPlaceholder lat={site.latitude} lon={site.longitude} />
      )}
      <span
        title={title}
        className={cn(
          "absolute bottom-2.5 left-3 inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-full border border-foreground/[0.08] bg-content1 pl-2 pr-2.5 text-[11px] font-medium",
          age.tone === "none" ? "text-default-400" : age.tone === "stale" ? "text-warning" : "text-foreground"
        )}
      >
        <span aria-hidden className={cn("h-[7px] w-[7px] rounded-full", DOT[age.tone])} />
        {label}
      </span>
    </div>
  );
}
