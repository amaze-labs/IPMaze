/**
 * One site in the /sites grid (spec §3.2): photo band + freshness chip,
 * name and description, then aligned rows in the Networks / Hosts idiom —
 * link line, public address, aggregate utilization — count chips, peer
 * chips and two scoped links into Networks / Hosts. The link and public
 * rows are drawn only when they have something to say (#190).
 *
 * A click anywhere on the card opens `/sites/:id`; the name is the real
 * link (keyboard, middle-click, "open in new tab") and the card's focus
 * ring follows it. The links inside stop propagation, so they never
 * trigger the card's own navigation as well.
 */
import { memo, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeftRight, ArrowRight, Cloud, Gauge, Globe, Network as NetworkIcon, Router, Server } from "lucide-react";
import { SiteBand } from "@/components/common/SiteBand";

import type { Site, SiteOverview } from "@/api/schemas";
import { card } from "@/components/common/Section";
import { Chip } from "@/components/common/Chip";
import i18n, { locale } from "@/i18n";
import { siteLabel } from "@/lib/siteEmoji";
import {
  formatCoords,
  formatMbps,
  GBIT_THRESHOLD_MBPS,
  linkLine,
  sitePosition,
  type LinkLine as LinkLineData,
} from "@/lib/siteFormat";
import { shortAgo } from "@/lib/shortAgo";
import { utilizationTone } from "@/lib/utilization";
import { cn } from "@/lib/utils";
import { SiteCardBand } from "./SiteCardBand";

export interface SitePeer {
  site: Site;
  /** "VPN" and / or overlay names, in that order. */
  kinds: string[];
}

export interface SiteCardProps {
  site: Site;
  /** Undefined while the overview loads, or when it failed. */
  overview?: SiteOverview;
  peers: SitePeer[];
  now: number;
}

const TONE_FILL = { success: "bg-success", warning: "bg-warning", danger: "bg-danger" } as const;

const stop = (e: MouseEvent) => e.stopPropagation();

function Row({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <>
      <span className="flex text-default-400" title={label} aria-label={label} role="img">
        {icon}
      </span>
      <span className="flex min-w-0 items-center gap-2">{children}</span>
    </>
  );
}

/** The subscription alone, `subscribed 1000↓ / 300↑` — what the link row
 *  says without a speedtest. Null when none is recorded either. */
export function subscriptionText(site: Site): string | null {
  const down = site.download_mbps;
  const up = site.upload_mbps;
  if (down == null && up == null) return null;
  // One unit for the pair: a 10G site reads `10G↓ / 10G↑`, never `10000↓`.
  const gbit = Math.max(down ?? 0, up ?? 0) >= GBIT_THRESHOLD_MBPS;
  const fmt = (v: number | null | undefined) => (v != null ? formatMbps(v, gbit) : "—");
  return i18n.t("sites:card.subscription", { down: fmt(down), up: fmt(up) });
}

export function LinkLine({ line }: { line: LinkLineData }) {
  const { t } = useTranslation(["sites", "common"]);
  const m = "text-default-400";
  return (
    <span
      className="flex min-w-0 flex-wrap gap-x-[0.6ch] font-mono text-xs tabular-nums"
      title={t("card.linkTitle", { unit: line.unit })}
    >
      <span className="whitespace-nowrap">
        {line.down}↓{line.subscribedDown && <span className={m}> / {line.subscribedDown}</span>} <span className={m}>·</span>
      </span>
      <span className="whitespace-nowrap">
        {line.up}↑{line.subscribedUp && <span className={m}> / {line.subscribedUp}</span>}
        {line.ping && <span className={m}> ·</span>}
      </span>
      {line.ping && <span className={cn("whitespace-nowrap", m)}>{line.ping}</span>}
    </span>
  );
}

function PublicLine({ address, more }: { address: string; more: number }) {
  return (
    <>
      <span className="truncate font-mono text-[12.5px] tabular-nums">{address}</span>
      {more > 0 && <span className="whitespace-nowrap font-mono text-[10.5px] text-default-400">+{more}</span>}
    </>
  );
}

/** The address-space bar; `compact` (the Home's sites table) drops the
 *  used/usable figures and keeps the percentage. */
export function Space({ o, compact = false }: { o?: SiteOverview; compact?: boolean }) {
  const { t } = useTranslation(["sites", "common"]);
  if (!o) return <span className="font-mono text-[11.5px] text-default-400">—</span>;
  if (o.networks === 0 || o.usable <= 0) return <span className="text-xs text-default-400">{t("card.space.noNetworks")}</span>;
  // Same anatomy as a network row: used (static + DHCP clients, #163) in the
  // tone, the leases the pools can still hand out as a secondary tint.
  const poolFree = o.dhcp_free;
  const allocW = Math.min(100, (o.allocated / o.usable) * 100);
  const poolW = Math.min(100 - allocW, (poolFree / o.usable) * 100);
  const pct = Math.round((o.allocated / o.usable) * 100);
  const tone = o.networks_full > 0 ? "danger" : utilizationTone(pct) === "success" ? "success" : "warning";
  const n = (v: number) => v.toLocaleString(locale());
  const facts = {
    used: n(o.allocated),
    free: n(o.free),
    usable: n(o.usable),
    networks: t("common:counts.networks", { count: o.networks }),
  };
  const title =
    o.dhcp_pool > 0
      ? t("card.space.titlePools", {
          ...facts,
          pool: n(o.dhcp_pool),
          clients: n(o.dhcp_clients),
          leasesFree: n(o.dhcp_free),
        })
      : t("card.space.title", facts);
  return (
    <>
      <span title={title} aria-hidden className="flex h-1 min-w-[60px] flex-1 overflow-hidden rounded-full bg-content3">
        <span className={cn("h-full", TONE_FILL[tone])} style={{ width: `${allocW}%` }} />
        {poolW > 0 && <span className="h-full bg-secondary/40" style={{ width: `${poolW}%` }} />}
      </span>
      <span className="sr-only">{title}</span>
      {!compact && (
        <span className="whitespace-nowrap font-mono text-[11.5px] tabular-nums text-default-500">
          {n(o.allocated)}/{n(o.usable)}
        </span>
      )}
      <span className="font-mono text-[11.5px] tabular-nums text-default-400">{pct}%</span>
      {o.networks_full > 0 && (
        <Chip tone="danger" className="font-medium">
          {t("card.space.full", { count: o.networks_full })}
        </Chip>
      )}
    </>
  );
}

function Counts({ o, cloud }: { o: SiteOverview; cloud: boolean }) {
  const { t } = useTranslation(["sites", "common"]);
  const appliances = o.appliances.router + o.appliances.switch + o.appliances.ap;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Chip mono title={t("common:counts.networks", { count: o.networks })}>
        <NetworkIcon size={11} aria-hidden />
        {t("card.counts.nets", { count: o.networks })}
      </Chip>
      <Chip mono title={t("card.counts.hostsTitle", { physical: o.physical, virtual: o.virtual })}>
        <Server size={11} aria-hidden />
        {t("common:counts.hosts", { count: o.hosts })} · {t("common:counts.vms", { count: o.virtual })}
      </Chip>
      {/* What a provider runs isn't a device: a cloud site often has none. */}
      {!(cloud && appliances === 0) && <Chip
        mono
        tone={appliances === 0 ? "muted" : "neutral"}
        title={t("card.counts.appliancesTitle", {
          router: o.appliances.router,
          switch: o.appliances.switch,
          ap: o.appliances.ap,
        })}
      >
        <Router size={11} aria-hidden />
        {t("card.counts.appliances", { count: appliances })}
      </Chip>}
    </div>
  );
}

const GHOST =
  "inline-flex h-[30px] items-center gap-1.5 rounded-small px-2.5 text-xs font-medium text-default-500 transition-colors " +
  "hover:bg-content2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60";

export const SiteCard = memo(function SiteCard({ site, overview, peers, now }: SiteCardProps) {
  const { t } = useTranslation(["sites", "common"]);
  const navigate = useNavigate();
  const updated = shortAgo(site.updated_at, now);
  const line = linkLine(site);
  const subscription = line ? null : subscriptionText(site);
  const pub = overview?.main_public_address;
  const position = sitePosition(site);
  const open = () => {
    // A drag that selected text is not a click on the card.
    if (window.getSelection()?.toString()) return;
    navigate(`/sites/${site.id}`);
  };
  return (
    <article
      onClick={open}
      className={cn(
        card,
        "group relative isolate flex cursor-pointer min-w-0 flex-col overflow-hidden transition-[border-color,box-shadow]",
        "hover:border-primary/40 hover:shadow-lg",
        "has-[[data-card-link]:focus-visible]:ring-2 has-[[data-card-link]:focus-visible]:ring-primary"
      )}
    >
      <SiteBand color={site.color} />
      <SiteCardBand site={site} now={now} />

      <div className="flex flex-1 flex-col gap-[11px] px-4 pb-3 pt-3.5">
        <div className="min-w-0">
          <div className="flex min-w-0 items-baseline gap-2">
            <h2 className="min-w-0 truncate text-base font-semibold tracking-tight">
              <Link
                to={`/sites/${site.id}`}
                data-card-link
                onClick={stop}
                className="text-foreground outline-none"
              >
                {site.icon_emoji && (
                  <span aria-hidden className="mr-1.5">
                    {site.icon_emoji}
                  </span>
                )}
                {site.name}
              </Link>
            </h2>
            {site.cloud && (
              // A provider's region (#528).
              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-default-400" title={t("cloud.title")}>
                <Cloud size={11} aria-hidden />
                {t("cloud.chip")}
              </span>
            )}
            {position && (
              <span
                className="ml-auto shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums text-default-400"
                title={position.estimated ? t("position.estimated") : undefined}
              >
                {position.estimated ? `≈ ${position.place}` : formatCoords(position.lat, position.lon)}
              </span>
            )}
          </div>
          {site.description ? (
            <p className="mt-0.5 truncate text-xs text-default-400" title={site.description}>
              {site.description}
            </p>
          ) : null}
        </div>

        <div className="grid grid-cols-[14px_minmax(0,1fr)] items-center gap-x-[9px] gap-y-[7px]">
          {/* Empty slots are not drawn (#190): the speedtest line only with a
              speedtest, else the subscription alone, else no row; the public
              address only when one is subscribed or reported. */}
          {line ? (
            <Row icon={<Gauge size={14} />} label={t("card.rows.link")}>
              <LinkLine line={line} />
              {site.cloud && <p className="text-[11px] text-default-400">{t("cloudPage.measuredHere")}</p>}
            </Row>
          ) : subscription ? (
            <Row icon={<Gauge size={14} />} label={t("card.rows.subscription")}>
              <span className="truncate text-xs text-default-400">{subscription}</span>
            </Row>
          ) : null}
          {pub && (
            <Row icon={<Globe size={14} />} label={t("card.rows.public")}>
              <PublicLine address={pub} more={overview!.more_public_addresses} />
            </Row>
          )}
          <Row icon={<NetworkIcon size={14} />} label={t("card.rows.space")}>
            <Space o={overview} />
          </Row>
        </div>

        {overview && <Counts o={overview} cloud={site.cloud} />}

        <div className="flex min-h-[22px] flex-wrap items-center gap-1.5">
          {peers.length === 0 ? (
            <span className="text-[11.5px] text-default-400">{overview ? t("card.notTunnelled") : ""}</span>
          ) : (
            peers.map((p) => (
              <Link
                key={p.site.id}
                to={`/sites/${p.site.id}`}
                onClick={stop}
                title={t("card.tunnelledTo", { site: p.site.name })}
                className={cn(
                  "inline-flex h-[22px] max-w-full items-center gap-1 rounded-full border border-foreground/[0.08] pl-[7px] pr-[9px] text-[11px] font-medium text-foreground",
                  "hover:border-primary/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60"
                )}
              >
                <ArrowLeftRight size={11} className="shrink-0 text-default-400" aria-hidden />
                <span className="truncate">{siteLabel(p.site)}</span>
                <span className="shrink-0 text-[10.5px] font-normal text-default-400">· {p.kinds.join(" · ")}</span>
              </Link>
            ))
          )}
        </div>
      </div>

      <div className="mt-auto flex items-center gap-1 border-t border-foreground/[0.06] px-2 py-1.5">
        <Link to={`/networks?site=${site.id}`} onClick={stop} className={GHOST}>
          {t("common:entities.networks")} <ArrowRight size={13} aria-hidden />
        </Link>
        <Link to={`/hosts?site=${site.id}`} onClick={stop} className={GHOST}>
          {t("common:entities.hosts")} <ArrowRight size={13} aria-hidden />
        </Link>
        <span className="ml-auto pr-2 text-[11px] text-default-400" title={new Date(site.updated_at).toLocaleString(locale())}>
          {updated === t("common:time.justNow") ? t("card.updatedJustNow") : t("card.updated", { age: updated })}
        </span>
      </div>
    </article>
  );
});
