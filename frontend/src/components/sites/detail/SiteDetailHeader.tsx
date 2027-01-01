import { Suspense, lazy } from "react";
import { Cloud, Globe, MapPin, Network as NetworkIcon, Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { Site, SiteOverview } from "@/api/schemas";
import { Chip } from "@/components/common/Chip";
import { CopyChip } from "@/components/common/CopyableValue";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { formatCoords, sitePosition, speedtestAge, speedtestChipLabel, speedtestChipTitle } from "@/lib/siteFormat";
import { siteImageSrc } from "@/lib/siteImage";
import { cn } from "@/lib/utils";
import { locale } from "@/i18n";
import { BackLink } from "@/components/common/BackLink";

export interface SiteDetailHeaderProps {
  site: Site;
  /** The site's overview row: adds the `5 nets · 13%` and `N full` chips. */
  overview?: SiteOverview;
  canEdit: boolean;
  canDelete: boolean;
  onEdit: () => void;
  onDelete: () => void;
  isDeleting?: boolean;
  /** Defaults to `/sites`. */
  backHref?: string;
  /** Pin "now" (checks, screenshots). Defaults to the render time. */
  now?: number;
}

const MiniMap = lazy(() =>
  import("@/components/map/MiniMap").then((m) => ({ default: m.MiniMap }))
);

const TONE_DOT = {
  fresh: "bg-success",
  old: "bg-default-400",
  stale: "bg-warning",
  missing: "border-[1.5px] border-warning",
} as const;

/**
 * The header's thumbnail: the site's photo, else its emoji on a tinted
 * tile, else a small static map of where it is — the same thumbnail-mode
 * MiniMap the list cards use (no drag, no zoom, no attribution). An icon for
 * a site without a position (#572).
 */
function SiteThumb({ site }: { site: Site }) {
  const img = siteImageSrc(site.image_base64);
  if (img) return <img src={img} alt="" className="h-full w-full object-cover" />;
  if (site.icon_emoji) {
    return (
      <div
        role="img"
        aria-label={site.icon_emoji}
        className="grid h-full w-full place-items-center bg-gradient-to-br from-primary/15 to-primary/5 text-[28px] sm:text-[38px]"
      >
        {site.icon_emoji}
      </div>
    );
  }
  const position = sitePosition(site);
  if (!position) {
    return (
      <div aria-hidden className="grid h-full w-full place-items-center text-default-400">
        <MapPin className="h-6 w-6 sm:h-8 sm:w-8" strokeWidth={1.5} />
      </div>
    );
  }
  return (
    <div aria-hidden className="pointer-events-none h-full w-full">
      <Suspense fallback={<div className="h-full w-full animate-pulse bg-content2" />}>
        <MiniMap latitude={position.lat} longitude={position.lon} estimated={position.estimated} zoom={11} />
      </Suspense>
    </div>
  );
}

/**
 * §3.3 item 1: thumbnail (not a hero), name, what the chips answer at a
 * glance (freshness, where, public address, how full), description, and the
 * two write actions. No eyebrow, no gradient title.
 */
export function SiteDetailHeader({
  site,
  overview,
  canEdit,
  canDelete,
  onEdit,
  onDelete,
  isDeleting,
  backHref = "/sites",
  now = Date.now(),
}: SiteDetailHeaderProps) {
  const { t } = useTranslation(["sites", "common"]);
  const age = speedtestAge(site, now);
  const pub = overview?.main_public_address ?? null;
  // Nothing recorded: what the agent sees stands in, and says it is that.
  const detectedOnly = !!pub && !overview?.detected?.covered && overview?.detected?.address === pub;
  const position = sitePosition(site);
  const pct = overview && overview.usable > 0 ? Math.round((overview.allocated / overview.usable) * 100) : 0;

  return (
    <header className="pb-4">
      <BackLink to={backHref} label={t("common:entities.sites")} className="mb-3" />

      <div className="flex flex-wrap items-start gap-4 sm:flex-nowrap">
        <div className="isolate h-14 w-14 shrink-0 overflow-hidden rounded-2xl [clip-path:inset(0_round_1rem)] border border-foreground/[0.08] bg-content2 sm:h-[76px] sm:w-[76px]">
          <SiteThumb site={site} />
        </div>

        <div className="min-w-0 flex-1 basis-[calc(100%-5rem)] sm:basis-auto">
          <h1 className="mb-1.5 break-words text-2xl font-semibold tracking-tight">{site.name}</h1>

          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {/* Without a speedtest, no chip at all — unless the site expects
                an agent: then the "No speedtest yet" warning (#190). */}
            {age && (
              <span
                className={cn(
                  "inline-flex h-[22px] items-center gap-1.5 rounded-full border border-foreground/[0.08] bg-content1 pl-2 pr-2.5 text-[11px] font-medium",
                  age.warning ? "text-warning" : "text-foreground"
                )}
                title={
                  site.latest_speedtest
                    ? t(age.tone === "stale" ? "header.latestAtStale" : "header.latestAt", {
                        date: new Date(site.latest_speedtest.measured_at).toLocaleString(locale()),
                      })
                    : speedtestChipTitle(age)
                }
              >
                <span aria-hidden className={cn("h-[7px] w-[7px] rounded-full", TONE_DOT[age.tone])} />
                {speedtestChipLabel(age)}
              </span>
            )}

            {site.cloud && (
              // A provider's region (#528): its VMs have no nodes, its servers no cables.
              <Chip title={t("cloud.title")}>
                <Cloud size={11} aria-hidden className="text-default-400" />
                {t("cloud.chip")}
              </Chip>
            )}

            {position?.estimated && (
              <Chip title={position.place ?? undefined}>
                <MapPin size={11} aria-hidden className="text-default-400" />
                {t("position.estimated")}
              </Chip>
            )}

            {position && !position.estimated && (
              <CopyChip value={`${position.lat}, ${position.lon}`} kind={t("copyKinds.coordinates")}>
                <MapPin size={11} aria-hidden className="text-default-400" />
                {formatCoords(position.lat, position.lon)}
              </CopyChip>
            )}

            {pub && (
              <CopyChip value={pub} kind={t("copyKinds.publicAddress")}>
                <Globe size={11} aria-hidden className="text-default-400" />
                {pub}
                {detectedOnly && <span className="font-sans text-default-400">· {t("header.detected")}</span>}
              </CopyChip>
            )}
            {pub && !!overview?.more_public_addresses && (
              <a
                href="#public-addresses"
                className="inline-flex min-h-6 items-center font-mono text-[11px] text-link hover:underline"
                aria-label={t("header.morePublic", { count: overview.more_public_addresses })}
              >
                +{overview.more_public_addresses}
              </a>
            )}

            {overview && overview.networks > 0 && (
              <Chip mono>
                <NetworkIcon size={11} aria-hidden className="text-default-400" />
                {t("card.counts.nets", { count: overview.networks })} · {pct}%
              </Chip>
            )}
            {overview && overview.networks_full > 0 && (
              <Chip tone="danger" className="font-medium">
                {t("card.space.full", { count: overview.networks_full })}
              </Chip>
            )}
          </div>

          {site.description && <p className="max-w-3xl text-sm text-default-500">{site.description}</p>}
        </div>

        <div className="flex shrink-0 gap-2">
          <ReadOnlyTooltip show={!canEdit} whole>
            <Button variant="outline" size="sm" isDisabled={!canEdit} onPress={onEdit} startContent={<Pencil size={13} />}>
              {t("common:actions.edit")}
            </Button>
          </ReadOnlyTooltip>
          <ReadOnlyTooltip show={!canDelete} whole>
            <Button
              variant="danger-soft"
              size="sm"
              isDisabled={!canDelete}
              isLoading={isDeleting}
              onPress={onDelete}
              startContent={<Trash2 size={13} />}
            >
              {t("common:actions.delete")}
            </Button>
          </ReadOnlyTooltip>
        </div>
      </div>
    </header>
  );
}
