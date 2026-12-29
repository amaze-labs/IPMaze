import { Suspense, lazy } from "react";
import { ExternalLink } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { Site } from "@/api/schemas";
import { CopyableValue } from "@/components/common/CopyableValue";
import { Section, tableHead } from "@/components/common/Section";
import { sitePosition } from "@/lib/siteFormat";

// MiniMap is code-split: leaflet + MapLibre (+ their CSS) only ship
// once a page that mounts a map renders.
const MiniMap = lazy(() =>
  import("@/components/map/MiniMap").then((m) => ({ default: m.MiniMap }))
);

export interface SiteLocationSectionProps {
  site: Pick<Site, "latitude" | "longitude" | "cloud" | "region" | "zone">;
}

/** "45.78 N, 8.79 E" — hemisphere letters instead of signs. */
function hemi(v: number, pos: string, neg: string, digits: number) {
  return `${Math.abs(v).toFixed(digits)} ${v < 0 ? neg : pos}`;
}

/**
 * §3.3 item 7 — the site's lazy Leaflet mini-map, at the end of the
 * detail: coordinates are identity, not the answer. The coordinates copy
 * as plain decimal degrees ("lat, lon"), the form any map accepts. A cloud
 * site says its region and zone too (#717). Nothing at all for a site with
 * neither (#572).
 */
export function SiteLocationSection({ site }: SiteLocationSectionProps) {
  const { t } = useTranslation("sites");
  const position = sitePosition(site);
  const where = site.cloud
    ? ([["region", site.region], ["zone", site.zone]] as const).filter(([, value]) => value)
    : [];
  const region = where.length > 0 && (
    <div className="flex flex-wrap gap-x-7 gap-y-3 @2xl:flex-col">
      {where.map(([key, value]) => (
        <div key={key} className="min-w-0">
          <div className={`mb-1 ${tableHead}`}>{t(`form.${key}`)}</div>
          <div className="break-words text-[13px] text-foreground">{value}</div>
        </div>
      ))}
    </div>
  );
  if (!position) {
    return region ? <Section title={t("form.location")} className="@container mb-[18px]">{region}</Section> : null;
  }
  const { lat, lon } = position;
  const decimal = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  const osm = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=13/${lat}/${lon}`;

  const map = (
    <div className="isolate aspect-[4/3] w-full overflow-hidden rounded-2xl [clip-path:inset(0_round_1rem)] bg-content2 @md:aspect-[16/7]">
      <Suspense fallback={<div className="h-full w-full bg-content2/40 animate-pulse" />}>
        <MiniMap latitude={lat} longitude={lon} estimated={position.estimated} showAttribution />
      </Suspense>
    </div>
  );
  // An estimate has no coordinates to print, copy or look up (#717).
  if (position.estimated) {
    return (
      <Section title={t("form.location")} className="@container mb-[18px]">
        <p className="mb-2 text-[13px] text-default-500">
          {position.place} · {t("position.estimated")}
        </p>
        <div className="grid gap-4 @2xl:grid-cols-[minmax(0,1fr)_16rem]">
          {map}
          {region}
        </div>
      </Section>
    );
  }

  return (
    <Section
      title={t("form.location")}
      className="@container mb-[18px]"
      right={
        <a
          href={osm}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-link hover:underline underline-offset-2"
        >
          OpenStreetMap <ExternalLink size={11} />
        </a>
      }
    >
      <div className="grid gap-4 @2xl:grid-cols-[minmax(0,1fr)_16rem]">
        {/* Clipped, not only rounded: the tiles are positioned layers. */}
        {map}
        <div className="flex flex-col gap-3">
          {region}
          <div>
            <div className={`mb-1 ${tableHead}`}>{t("location.coordinates")}</div>
            <CopyableValue value={decimal} kind={t("copyKinds.coordinates")} className="font-mono tabular-nums text-[13px] text-foreground">
              {hemi(lat, t("format.compass.n"), t("format.compass.s"), 4)}, {hemi(lon, t("format.compass.e"), t("format.compass.w"), 4)}
            </CopyableValue>
          </div>
        </div>
      </div>
    </Section>
  );
}
