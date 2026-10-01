/**
 * One site in the /sites grid (spec §3.2): photo band + freshness chip,
 * name and description, then aligned rows in the Networks / Hosts idiom —
 * link line, public address, aggregate utilization — count chips, peer
 * chips and two scoped links into Networks / Hosts.
 *
 * A click anywhere on the card opens `/sites/:id`; the name is the real
 * link (keyboard, middle-click, "open in new tab") and the card's focus
 * ring follows it. The links inside stop propagation, so they never
 * trigger the card's own navigation as well.
 */
import { memo, type MouseEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeftRight, ArrowRight, Gauge, Globe, Network as NetworkIcon, Router, Server } from "lucide-react";

import type { Site, SiteOverview } from "@/api/schemas";
import { siteLabel } from "@/lib/siteEmoji";
import {
  formatCoords,
  formatMbps,
  GBIT_THRESHOLD_MBPS,
  linkLine,
  publicAddress,
  speedtestAge,
} from "@/lib/siteFormat";
import { shortAgo } from "@/lib/shortAgo";
import { utilizationTone } from "@/lib/utilization";
import { cn, plural } from "@/lib/utils";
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
  /** Free-text query to mark in the name. */
  highlight?: string;
}

const TONE_FILL = { success: "bg-success", warning: "bg-warning", danger: "bg-danger" } as const;

const stop = (e: MouseEvent) => e.stopPropagation();

const CHIP =
  "inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-full border border-foreground/[0.08] px-2 font-mono text-[11px] tabular-nums text-default-500";

function Marked({ text, query }: { text: string; query?: string }) {
  const q = query?.trim();
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (!q || at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-[3px] bg-primary/35 px-px text-inherit">{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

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

function LinkLine({ site, now }: { site: Site; now: number }) {
  const line = linkLine(site);
  if (!line) {
    const down = site.download_mbps;
    const up = site.upload_mbps;
    // One unit for the pair: a 10G site reads `10G↓ / 10G↑`, never `10000↓`.
    const gbit = Math.max(down ?? 0, up ?? 0) >= GBIT_THRESHOLD_MBPS;
    const fmt = (v: number | null | undefined) => (v != null ? formatMbps(v, gbit) : "—");
    const subscribed = down != null || up != null ? `subscribed ${fmt(down)}↓ / ${fmt(up)}↑` : null;
    // No agent expected here (#180): just the subscription, or a muted dash
    // — never "No speedtest", which reads like something is missing.
    if (speedtestAge(site, now).tone === "off") {
      return <span className="truncate text-xs text-default-400">{subscribed ?? "—"}</span>;
    }
    const sub = subscribed ? ` · ${subscribed}` : " · no subscription recorded";
    return <span className="truncate text-xs text-default-400">No speedtest{sub}</span>;
  }
  const m = "text-default-400";
  return (
    <span
      className="flex min-w-0 flex-wrap gap-x-[0.6ch] font-mono text-xs tabular-nums"
      title={`Latest speedtest vs subscribed, ${line.unit}`}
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

function PublicLine({ site, now }: { site: Site; now: number }) {
  const pub = publicAddress(site, now);
  if (!pub) return <span className="text-xs text-default-400">none recorded</span>;
  return (
    <>
      <span className="truncate font-mono text-[12.5px] tabular-nums">{pub.value}</span>
      <span className="whitespace-nowrap text-[10.5px] text-default-400">
        {pub.source === "subscribed" ? "subscribed" : pub.age ? `reported · ${pub.age}` : "reported"}
      </span>
    </>
  );
}

function Space({ o }: { o?: SiteOverview }) {
  if (!o) return <span className="font-mono text-[11.5px] text-default-400">—</span>;
  if (o.networks === 0 || o.usable <= 0) return <span className="text-xs text-default-400">No networks</span>;
  // Same anatomy as a network row: used (static + DHCP clients, #163) in the
  // tone, the leases the pools can still hand out as a secondary tint.
  const poolFree = o.dhcp_free;
  const allocW = Math.min(100, (o.allocated / o.usable) * 100);
  const poolW = Math.min(100 - allocW, (poolFree / o.usable) * 100);
  const pct = Math.round((o.allocated / o.usable) * 100);
  const tone = o.networks_full > 0 ? "danger" : utilizationTone(pct) === "success" ? "success" : "warning";
  const title =
    `${o.allocated.toLocaleString()} used` +
    (o.dhcp_pool > 0
      ? `, DHCP pools of ${o.dhcp_pool.toLocaleString()} (${o.dhcp_clients.toLocaleString()} DHCP clients, ${o.dhcp_free.toLocaleString()} leases free)`
      : "") +
    `, ${o.free.toLocaleString()} free of ${o.usable.toLocaleString()} usable across ${o.networks} network${o.networks === 1 ? "" : "s"}`;
  return (
    <>
      <span title={title} aria-hidden className="flex h-1 min-w-[60px] flex-1 overflow-hidden rounded-full bg-content3">
        <span className={cn("h-full", TONE_FILL[tone])} style={{ width: `${allocW}%` }} />
        {poolW > 0 && <span className="h-full bg-secondary/40" style={{ width: `${poolW}%` }} />}
      </span>
      <span className="sr-only">{title}</span>
      <span className="whitespace-nowrap font-mono text-[11.5px] tabular-nums text-default-500">
        {o.allocated.toLocaleString()}/{o.usable.toLocaleString()}
      </span>
      <span className="font-mono text-[11.5px] tabular-nums text-default-400">{pct}%</span>
      {o.networks_full > 0 && (
        <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-danger/40 bg-danger/10 px-2 text-[11px] font-medium text-danger">
          {o.networks_full} full
        </span>
      )}
    </>
  );
}

function Counts({ o }: { o: SiteOverview }) {
  const appliances = o.appliances.router + o.appliances.switch + o.appliances.ap;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className={CHIP} title={plural(o.networks, "network")}>
        <NetworkIcon size={11} aria-hidden />
        {plural(o.networks, "net")}
      </span>
      <span className={CHIP} title={`${o.physical} physical, ${o.virtual} virtual`}>
        <Server size={11} aria-hidden />
        {plural(o.hosts, "host")} · {plural(o.virtual, "VM")}
      </span>
      <span
        className={cn(CHIP, appliances === 0 && "text-default-400")}
        title={`${o.appliances.router} routers, ${o.appliances.switch} switches, ${o.appliances.ap} access points`}
      >
        <Router size={11} aria-hidden />
        {appliances} appl.
      </span>
    </div>
  );
}

const GHOST =
  "inline-flex h-[30px] items-center gap-1.5 rounded-small px-2.5 text-xs font-medium text-default-500 transition-colors " +
  "hover:bg-content2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60";

export const SiteCard = memo(function SiteCard({ site, overview, peers, now, highlight }: SiteCardProps) {
  const navigate = useNavigate();
  const updated = shortAgo(site.updated_at, now);
  const open = () => {
    // A drag that selected text is not a click on the card.
    if (window.getSelection()?.toString()) return;
    navigate(`/sites/${site.id}`);
  };
  return (
    <article
      onClick={open}
      className={cn(
        "group relative isolate flex cursor-pointer min-w-0 flex-col overflow-hidden rounded-[20px] border border-foreground/[0.08] bg-content1 transition-[border-color,box-shadow]",
        "hover:border-primary/40 hover:shadow-lg",
        "has-[[data-card-link]:focus-visible]:ring-2 has-[[data-card-link]:focus-visible]:ring-primary"
      )}
    >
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
                <Marked text={site.name} query={highlight} />
              </Link>
            </h2>
            <span className="ml-auto shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums text-default-400">
              {formatCoords(site.latitude, site.longitude)}
            </span>
          </div>
          {site.description ? (
            <p className="mt-0.5 truncate text-xs text-default-400" title={site.description}>
              {site.description}
            </p>
          ) : null}
        </div>

        <div className="grid grid-cols-[14px_minmax(0,1fr)] items-center gap-x-[9px] gap-y-[7px]">
          <Row icon={<Gauge size={14} />} label="Link: latest speedtest vs subscribed · ping">
            <LinkLine site={site} now={now} />
          </Row>
          <Row icon={<Globe size={14} />} label="Public address">
            <PublicLine site={site} now={now} />
          </Row>
          <Row icon={<NetworkIcon size={14} />} label="Address space: every network at this site">
            <Space o={overview} />
          </Row>
        </div>

        {overview && <Counts o={overview} />}

        <div className="flex min-h-[22px] flex-wrap items-center gap-1.5">
          {peers.length === 0 ? (
            <span className="text-[11.5px] text-default-400">{overview ? "Not tunnelled to any site" : ""}</span>
          ) : (
            peers.map((p) => (
              <Link
                key={p.site.id}
                to={`/sites/${p.site.id}`}
                onClick={stop}
                title={`Tunnelled to ${p.site.name}`}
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
          Networks <ArrowRight size={13} aria-hidden />
        </Link>
        <Link to={`/hosts?site=${site.id}`} onClick={stop} className={GHOST}>
          Hosts <ArrowRight size={13} aria-hidden />
        </Link>
        <span className="ml-auto pr-2 text-[11px] text-default-400" title={new Date(site.updated_at).toLocaleString()}>
          updated {updated === "just now" ? updated : `${updated} ago`}
        </span>
      </div>
    </article>
  );
});
