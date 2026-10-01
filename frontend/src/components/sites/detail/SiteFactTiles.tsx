import type { ReactNode } from "react";
import { ArrowDown, ArrowUp, Building2, Check, Copy, Gauge, Globe, Radar } from "lucide-react";

import type { Site } from "@/api/schemas";
import { useCopyOnClick } from "@/components/common/CopyableValue";
import { Button } from "@/components/ui/Button";
import { GBIT_THRESHOLD_MBPS, formatAge, formatMbps, publicAddress, speedtestAge } from "@/lib/siteFormat";
import { cn } from "@/lib/utils";

export interface SiteFactTilesProps {
  site: Site;
  /** Opens the site editor from the "Subscription · add" hint (no-speedtest
   *  layout). Omitted, or without write access, the hint has no link. */
  onEdit?: () => void;
  canWrite?: boolean;
  /** "Don't expect an agent here" (#180): turns the site's
   *  `speedtest_expected` off. Omitted, or without write access, the
   *  set-up panel has no such action. */
  onAgentNotExpected?: () => void;
  agentNotExpectedPending?: boolean;
  agentNotExpectedError?: string | null;
  /** Pin "now" (checks, screenshots). Defaults to the render time. */
  now?: number;
}

export const SPEEDTEST_README =
  "https://github.com/IPMaze/IPMaze/blob/main/integrations/speedtest/README.md";

const none = (text = "—") => <span className="font-medium text-default-400">{text}</span>;

function Tile({
  label,
  icon,
  children,
  sub,
  className,
}: {
  label: string;
  icon: ReactNode;
  children: ReactNode;
  sub?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 rounded-[20px] border border-foreground/[0.06] bg-content1/60 px-4 py-3", className)}>
      <div className="mb-1 flex items-center gap-1.5 text-[10px] uppercase tracking-[0.18em] text-default-400">
        {icon}
        {label}
      </div>
      <div className="flex min-w-0 items-baseline gap-1.5 overflow-hidden whitespace-nowrap text-[17px] font-semibold leading-tight">
        {children}
      </div>
      {sub != null && <div className="mt-1 truncate text-[11.5px] text-default-400">{sub}</div>}
    </div>
  );
}

function CopyButton({ value }: { value: string }) {
  const { copied, copy } = useCopyOnClick(value);
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={copied ? "Copied" : `Copy ${value}`}
      title={copied ? "Copied" : `Copy ${value}`}
      className="grid h-[22px] w-[22px] shrink-0 place-items-center self-center rounded-md text-default-400 transition-colors hover:bg-content3 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
    >
      {copied ? <Check size={12} className="text-success" /> : <Copy size={12} />}
    </button>
  );
}

/** `.2` for a reported IP in the same /24 as the subscribed subnet — the tile
 *  is narrow and the first three octets are right above it. */
const inSubnetShort = (ip: string, subnet: string) => {
  const head = (v: string) => v.split("/")[0].split(".").slice(0, 3).join(".");
  return ip.split(".").length === 4 && head(ip) === head(subnet) ? `.${ip.split(".")[3]}` : ip;
};

/** The card's unit rule: Gbit/s for every value as soon as one of them
 *  reaches 10 000 Mbit/s, so `8.93G / 10G`, never `8930 / 10G`. */
const inGbit = (...values: (number | null | undefined)[]) =>
  Math.max(0, ...values.map((v) => v ?? 0)) >= GBIT_THRESHOLD_MBPS;

/** A measured speed against the subscription: the number, then a tiny meter
 *  and "91% of 1000" (capped at a full bar — a burst past the plan is not an
 *  error). No subscription → says so instead of a meter against nothing.
 *  `gbit` is shared by both speed tiles, so they and their captions agree. */
function SpeedTile({ label, up, measured, subscribed, gbit }: {
  label: string; up?: boolean; measured: number; subscribed?: number | null; gbit: boolean;
}) {
  const pct = subscribed ? Math.round((measured / subscribed) * 100) : null;
  return (
    <Tile
      label={label}
      icon={up ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
      sub={
        pct == null ? (
          "no subscription recorded"
        ) : (
          <span className="flex items-center gap-2">
            <span aria-hidden className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-content3">
              <span className="block h-full bg-success" style={{ width: `${Math.min(100, pct)}%` }} />
            </span>
            <span className="shrink-0 font-mono text-[11px] tabular-nums">
              {pct}% of {formatMbps(subscribed!, gbit)}
            </span>
          </span>
        )
      }
    >
      {/* The unit is spelled out next to the number: drop formatMbps's "G". */}
      <span className="font-mono font-medium tabular-nums">{formatMbps(measured, gbit).replace(/G$/, "")}</span>
      <span className="text-xs font-normal text-default-400">{gbit ? "Gbit/s" : "Mbit/s"}</span>
    </Tile>
  );
}

/**
 * §3.3 item 2: what the link does right now. With a speedtest: Download,
 * Upload (each vs subscribed), Ping, Public address + age, ISP. Without one:
 * a single wide tile saying how to run the agent — never four zeros that read
 * like an outage — then the public address and the subscription. When no
 * agent is expected here (`speedtestAge` → `off`, #180) the wide tile is not
 * drawn: the public address and the subscription share the row.
 */
export function SiteFactTiles({
  site,
  onEdit,
  canWrite = false,
  onAgentNotExpected,
  agentNotExpectedPending = false,
  agentNotExpectedError,
  now = Date.now(),
}: SiteFactTilesProps) {
  const st = site.latest_speedtest ?? null;
  const pub = publicAddress(site, now);
  const measuredAge = st ? formatAge(now - Date.parse(st.measured_at)) : null;
  const ago = (a: string) => (a === "just now" ? a : `${a} ago`);
  const reportedIpAge = (() => {
    if (!site.public_ip_updated_at) return null;
    const t = Date.parse(site.public_ip_updated_at);
    return Number.isNaN(t) ? null : formatAge(now - t);
  })();

  const publicTile = (
    <Tile
      label="Public address"
      icon={<Globe size={12} />}
      className={st ? "order-last col-span-2 @3xl:order-none @3xl:col-span-1" : undefined}
      sub={
        !pub
          ? "none recorded"
          : pub.source === "reported"
            ? `reported${pub.age ? ` · ${ago(pub.age)}` : ""}`
            : site.current_public_ip
              ? `subscribed · ${inSubnetShort(site.current_public_ip, pub.value)} seen${reportedIpAge ? ` ${ago(reportedIpAge)}` : ""}`
              : "subscribed"
      }
    >
      {pub ? (
        <>
          <span className="truncate font-mono text-[15.5px] font-medium tabular-nums">{pub.value}</span>
          <CopyButton value={pub.value} />
        </>
      ) : (
        none()
      )}
    </Tile>
  );

  if (!st) {
    const env = `IPMAZE_URL=${window.location.origin}\nIPMAZE_SITE_ID=${site.id}\nIPMAZE_TOKEN=ipmz_…`;
    const down = site.download_mbps ?? null;
    const upMbps = site.upload_mbps ?? null;
    const subGbit = inGbit(down, upMbps);
    const fmt = (v: number | null) => (v == null ? "—" : formatMbps(v, subGbit));
    const sub = down != null || upMbps != null ? `${fmt(down)}↓ / ${fmt(upMbps)}↑` : null;
    const subscriptionTile = (
      <Tile
        label="Subscription"
        icon={<Building2 size={12} />}
        sub={
          sub ? (
            `subscribed down / up, ${subGbit ? "Gbit/s" : "Mbit/s"}`
          ) : (
            <>
              not recorded
              {onEdit && canWrite && (
                <>
                  {" · "}
                  <button type="button" onClick={onEdit} className="text-primary-300 hover:underline underline-offset-2">
                    add
                  </button>
                </>
              )}
            </>
          )
        }
      >
        {sub ? <span className="font-mono font-medium tabular-nums">{sub}</span> : none()}
      </Tile>
    );
    if (speedtestAge(site, now).tone === "off") {
      return (
        <div className="@container mb-3.5">
          <div className="grid grid-cols-2 gap-2.5">
            {publicTile}
            {subscriptionTile}
          </div>
        </div>
      );
    }
    return (
      <div className="@container mb-3.5">
        <div className="grid grid-cols-2 gap-2.5 @3xl:grid-cols-3 @5xl:grid-cols-5">
          <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-3.5 rounded-[20px] border border-foreground/[0.06] bg-content1/60 px-4 py-3 @3xl:col-span-3 @3xl:flex-nowrap">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-dashed border-default-300 text-default-400">
              <Radar size={16} aria-hidden />
            </div>
            <div className="min-w-0 flex-1 basis-[calc(100%-3.5rem)] @3xl:basis-0">
              <div className="text-sm font-semibold">
                {site.current_public_ip?.trim()
                  ? `No speedtest yet — the public IP is reported${reportedIpAge ? ` (${ago(reportedIpAge)})` : ""}, but no speedtest has run here`
                  : "No speedtest agent has reported for this site"}
              </div>
              <p className="mt-0.5 text-xs text-default-400">
                Nothing to compare against a subscription either. Run the{" "}
                <span className="font-mono">ipmaze-speedtest</span> sidecar on this site's network with:
              </p>
              <div className="mt-1.5 flex items-start gap-1 rounded-lg bg-content2/70 px-2.5 py-1.5">
                <pre className="min-w-0 flex-1 overflow-x-auto font-mono text-[11.5px] leading-relaxed text-default-500">{env}</pre>
                <CopyButton value={env} />
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5 @3xl:flex-col @3xl:items-stretch">
              <a
                href={SPEEDTEST_README}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-9 shrink-0 items-center justify-center rounded-xl border border-primary/30 bg-primary/10 px-3.5 text-[13px] font-medium text-primary-300 transition-colors hover:bg-primary/15"
              >
                Set up agent
              </a>
              {onAgentNotExpected && canWrite && (
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={onAgentNotExpected}
                  isLoading={agentNotExpectedPending}
                  className="text-default-500"
                >
                  Don't expect an agent here
                </Button>
              )}
              {agentNotExpectedError && (
                <span role="alert" className="max-w-56 text-[11px] text-danger">
                  {agentNotExpectedError}
                </span>
              )}
            </div>
          </div>
          {publicTile}
          {subscriptionTile}
        </div>
      </div>
    );
  }

  const ping = st.ping_ms;
  const gbit = inGbit(st.download_mbps, st.upload_mbps, site.download_mbps, site.upload_mbps);
  return (
    <div className="@container mb-3.5">
      <div className="grid grid-cols-2 gap-2.5 @3xl:grid-cols-3 @5xl:grid-cols-5">
        <SpeedTile label="Download" measured={st.download_mbps} subscribed={site.download_mbps} gbit={gbit} />
        <SpeedTile label="Upload" up measured={st.upload_mbps} subscribed={site.upload_mbps} gbit={gbit} />
        <Tile label="Ping" icon={<Gauge size={12} />} sub={st.server || (ping == null ? "not reported" : undefined)}>
          {ping == null ? (
            none()
          ) : (
            <>
              <span className="font-mono font-medium tabular-nums">{ping < 1 ? "<1" : Math.round(ping)}</span>
              <span className="text-xs font-normal text-default-400">ms</span>
            </>
          )}
        </Tile>
        {publicTile}
        <Tile label="ISP" icon={<Building2 size={12} />} sub={measuredAge ? `measured ${ago(measuredAge)}` : undefined}>
          {st.isp ? <span className="truncate">{st.isp}</span> : none()}
        </Tile>
      </div>
    </div>
  );
}
