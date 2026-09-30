import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, Check, Copy, Globe, MapPin, Network as NetworkIcon, Pencil, Trash2 } from "lucide-react";

import type { Site, SiteOverview } from "@/api/schemas";
import { useCopyOnClick } from "@/components/common/CopyableValue";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { publicAddress, speedtestAge } from "@/lib/siteFormat";
import { cn } from "@/lib/utils";

export interface SiteDetailHeaderProps {
  site: Site;
  /** The site's overview row: adds the `5 nets · 13%` and `N full` chips. */
  overview?: SiteOverview;
  canWrite: boolean;
  onEdit: () => void;
  onDelete: () => void;
  isDeleting?: boolean;
  /** Defaults to `/sites`. */
  backHref?: string;
  /** Pin "now" (checks, screenshots). Defaults to the render time. */
  now?: number;
}

/** `image_base64` is RAW base64 (no `data:` prefix). The stored bytes are
 *  whatever the operator uploaded, so the type comes from the magic bytes. */
export function siteImageSrc(base64: string | null | undefined): string | null {
  if (!base64) return null;
  const mime = base64.startsWith("iVBOR")
    ? "image/png"
    : base64.startsWith("R0lGOD")
      ? "image/gif"
      : base64.startsWith("UklGR")
        ? "image/webp"
        : "image/jpeg";
  return `data:${mime};base64,${base64}`;
}

/** `45.78 N 8.79 E` — two decimals is ~1 km, enough to say where; the copy
 *  button carries the full precision. */
export function formatCoords(lat: number, lon: number): string {
  const h = (v: number, pos: string, neg: string) => `${Math.abs(v).toFixed(2)} ${v < 0 ? neg : pos}`;
  return `${h(lat, "N", "S")} ${h(lon, "E", "W")}`;
}

const CHIP =
  "inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-full border border-foreground/[0.08] px-2 text-[11px] text-default-500";

/** A chip that copies `value`: a real button, so it is keyboard reachable. */
function CopyChip({ value, label, children }: { value: string; label: string; children: ReactNode }) {
  const { copied, copy } = useCopyOnClick(value);
  return (
    <button
      type="button"
      onClick={copy}
      title={copied ? "Copied" : `Copy ${label}`}
      aria-label={copied ? `${label} copied` : `Copy ${label} ${value}`}
      className={cn(
        CHIP,
        "font-mono tabular-nums transition-colors hover:border-primary/40 hover:text-foreground",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
      )}
    >
      {children}
      {copied ? <Check size={11} className="text-success" /> : <Copy size={10} className="opacity-50" />}
    </button>
  );
}

const TONE_DOT = { fresh: "bg-success", stale: "bg-warning", none: "" } as const;

/**
 * §3.3 item 1: photo thumbnail (not a hero), name, what the chips answer at a
 * glance (freshness, where, public address, how full), description, and the
 * two write actions. No eyebrow, no gradient title.
 */
export function SiteDetailHeader({
  site,
  overview,
  canWrite,
  onEdit,
  onDelete,
  isDeleting,
  backHref = "/sites",
  now = Date.now(),
}: SiteDetailHeaderProps) {
  const img = siteImageSrc(site.image_base64);
  const age = speedtestAge(site, now);
  const pub = publicAddress(site, now);
  const pct = overview && overview.usable > 0 ? Math.round((overview.allocated / overview.usable) * 100) : 0;

  return (
    <header className="pb-4">
      <Link
        to={backHref}
        className="mb-3 inline-flex w-fit items-center gap-1.5 text-[12.5px] text-default-400 transition-colors hover:text-foreground"
      >
        <ArrowLeft size={13} />
        Sites
      </Link>

      <div className="flex flex-wrap items-start gap-4 sm:flex-nowrap">
        <div className="h-14 w-14 shrink-0 overflow-hidden rounded-2xl border border-foreground/[0.08] bg-content2 sm:h-[76px] sm:w-[76px]">
          {img ? (
            <img src={img} alt="" className="h-full w-full object-cover" />
          ) : (
            <div className="grid h-full w-full place-items-center bg-gradient-to-br from-primary/10 to-transparent">
              <MapPin size={20} className="text-primary-300" aria-hidden />
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1 basis-[calc(100%-5rem)] sm:basis-auto">
          <h1 className="mb-1.5 break-words text-2xl font-semibold tracking-tight">{site.name}</h1>

          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                "inline-flex h-[22px] items-center gap-1.5 rounded-full border border-foreground/[0.08] bg-content1 pl-2 pr-2.5 text-[11px] font-medium",
                age.tone === "none" ? "text-default-400" : "text-foreground"
              )}
              title={
                site.latest_speedtest
                  ? `Latest speedtest: ${new Date(site.latest_speedtest.measured_at).toLocaleString()}`
                  : "The speedtest agent has never reported for this site"
              }
            >
              <span
                aria-hidden
                className={cn(
                  "h-[7px] w-[7px] rounded-full",
                  age.tone === "none" ? "border-[1.5px] border-default-400" : TONE_DOT[age.tone]
                )}
              />
              {age.tone === "none" ? "No agent" : age.label === "just now" ? "Reported just now" : `Reported ${age.label} ago`}
            </span>

            <CopyChip value={`${site.latitude}, ${site.longitude}`} label="coordinates">
              <MapPin size={11} aria-hidden className="text-default-400" />
              {formatCoords(site.latitude, site.longitude)}
            </CopyChip>

            {pub && (
              <CopyChip value={pub.value} label="public address">
                <Globe size={11} aria-hidden className="text-default-400" />
                {pub.value}
                <span className="font-sans text-default-400">
                  · {pub.source === "subscribed" ? "subscribed" : pub.age ? `agent · ${pub.age}` : "agent"}
                </span>
              </CopyChip>
            )}

            {overview && overview.networks > 0 && (
              <span className={cn(CHIP, "font-mono tabular-nums")}>
                <NetworkIcon size={11} aria-hidden className="text-default-400" />
                {overview.networks} net{overview.networks === 1 ? "" : "s"} · {pct}%
              </span>
            )}
            {overview && overview.networks_full > 0 && (
              <span className={cn(CHIP, "border-danger/40 bg-danger/10 font-medium text-danger")}>
                {overview.networks_full} full
              </span>
            )}
          </div>

          {site.description ? (
            <p className="max-w-3xl text-sm text-default-500">{site.description}</p>
          ) : (
            <p className="text-sm italic text-default-400">No description</p>
          )}
        </div>

        <div className="flex shrink-0 gap-2">
          <ReadOnlyTooltip show={!canWrite}>
            <Button variant="outline" size="sm" isDisabled={!canWrite} onPress={onEdit} startContent={<Pencil size={13} />}>
              Edit
            </Button>
          </ReadOnlyTooltip>
          <ReadOnlyTooltip show={!canWrite}>
            <Button
              variant="danger-soft"
              size="sm"
              isDisabled={!canWrite}
              isLoading={isDeleting}
              onPress={onDelete}
              startContent={<Trash2 size={13} />}
            >
              Delete
            </Button>
          </ReadOnlyTooltip>
        </div>
      </div>
    </header>
  );
}
