import { ArrowDown, ArrowUp, Building2, Clock, Gauge } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { Site, SiteOverview } from "@/api/schemas";
import { FactTile } from "@/components/common/FactTile";
import { measuredFrom } from "@/lib/cloud";
import { GBIT_THRESHOLD_MBPS, formatMbps } from "@/lib/siteFormat";
import { shortAgo } from "@/lib/shortAgo";
import { locale } from "@/i18n";

export interface SiteFactTilesProps {
  site: Site;
  /** Names who a cloud site's measurement went out through. */
  overview?: SiteOverview | null;
  /** Opens the site editor from the "Not recorded · add" hints (public
   *  address, subscription). Omitted, or without write access, the hints
   *  have no link. */
  onEdit?: () => void;
  canWrite?: boolean;
  /** Pin "now" (checks, screenshots). Defaults to the render time. */
  now?: number;
}

/** Site values mix a mono number with a sans unit, on one line. */
const oneLine = "flex items-baseline gap-1.5 overflow-hidden whitespace-nowrap font-sans font-semibold";

/** The card's unit rule: Gbit/s for every value as soon as one of them
 *  reaches 10 000 Mbit/s, so `8.93G / 10G`, never `8930 / 10G`. */
const inGbit = (...values: (number | null | undefined)[]) =>
  Math.max(0, ...values.map((v) => v ?? 0)) >= GBIT_THRESHOLD_MBPS;

/** A measured speed against the subscription: the number, then a tiny meter
 *  and "91% of 1000" (capped at a full bar — a burst past the plan is not an
 *  error). No subscription → says so instead of a meter against nothing.
 *  `gbit` is shared by both speed tiles, so they and their captions agree. */
function SpeedTile({ label, up, measured, subscribed, gbit, note }: {
  label: string; up?: boolean; measured: number; subscribed?: number | null; gbit: boolean;
  /** Said instead of the comparison: a cloud site has no subscribed speed. */
  note?: string;
}) {
  const { t } = useTranslation("sites");
  const pct = subscribed ? Math.round((measured / subscribed) * 100) : null;
  return (
    <FactTile
      valueClassName={oneLine}
      // A sentence wraps on a phone instead of being cut.
      subClassName={note ? "whitespace-normal" : undefined}
      label={label}
      icon={up ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
      sub={
        note ? (
          note
        ) : pct == null ? (
          t("tiles.noSubscription")
        ) : (
          <span className="flex items-center gap-2">
            <span aria-hidden className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-content3">
              <span className="block h-full bg-success" style={{ width: `${Math.min(100, pct)}%` }} />
            </span>
            <span className="shrink-0 font-mono text-[11px] tabular-nums">
              {t("tiles.pctOf", { pct, subscribed: formatMbps(subscribed!, gbit) })}
            </span>
          </span>
        )
      }
    >
      {/* The unit is spelled out next to the number: drop formatMbps's "G". */}
      <span className="font-mono font-medium tabular-nums">{formatMbps(measured, gbit).replace(/G$/, "")}</span>
      <span className="text-xs font-normal text-default-400">{gbit ? "Gbit/s" : "Mbit/s"}</span>
    </FactTile>
  );
}

/** "Not recorded · add": a manual slot that is empty, an invitation to
 *  fill it in the editor (#190) — the link only with write access. */
function NotRecorded({ onEdit, canWrite }: { onEdit?: () => void; canWrite: boolean }) {
  const { t } = useTranslation(["sites", "common"]);
  return (
    <>
      {t("common:states.notRecorded")}
      {onEdit && canWrite && (
        <>
          {" · "}
          <button type="button" onClick={onEdit} className="text-link hover:underline underline-offset-2">
            {t("tiles.add")}
          </button>
        </>
      )}
    </>
  );
}

/**
 * §3.3 item 2: what the link does right now. With a speedtest: Download,
 * Upload (each vs subscribed), Ping, ISP — Ping and
 * ISP only when the agent reported them; without an ISP its tile becomes
 * "Measured" (when, and against which server), so the age always has a
 * tile. Without a speedtest — speedtest data is shown only when it exists
 * (#190), never four zeros that read like an outage, never a set-up prompt
 * (that lives in the site editor) — the subscription alone, "Not recorded ·
 * add" when empty (nothing at a cloud site). Public addresses have a section of their own (#610).
 */
export function SiteFactTiles({
  site,
  overview,
  onEdit,
  canWrite = false,
  now = Date.now(),
}: SiteFactTilesProps) {
  const { t } = useTranslation(["sites", "common"]);
  const st = site.latest_speedtest ?? null;
  const measuredAge = st ? shortAgo(st.measured_at, now) : null;
  const ago = (a: string) => (a === t("common:time.justNow") ? a : t("common:time.ago", { age: a }));
  const ping = st?.ping_ms ?? null;
  // Four tiles with a ping, three without: then the last one takes a phone's
  // whole second row.
  const four = ping != null;
  const last = four ? undefined : "col-span-2 @3xl:col-span-1";

  if (!st) {
    const down = site.download_mbps ?? null;
    const upMbps = site.upload_mbps ?? null;
    const subGbit = inGbit(down, upMbps);
    const fmt = (v: number | null) => (v == null ? "—" : formatMbps(v, subGbit));
    const sub = down != null || upMbps != null ? `${fmt(down)}↓ / ${fmt(upMbps)}↑` : null;
    // Nobody subscribes to a line in a cloud: one written there anyway still shows.
    if (site.cloud && !sub) return null;
    return (
      <div className="@container mb-[18px]">
        <div>
          <FactTile
            valueClassName={oneLine}
            label={t("tiles.subscription")}
            icon={<Building2 size={12} />}
            sub={sub ? t("tiles.subscriptionSub", { unit: subGbit ? "Gbit/s" : "Mbit/s" }) : undefined}
            empty={sub ? undefined : <NotRecorded onEdit={onEdit} canWrite={canWrite} />}
          >
            {sub && <span className="font-mono font-medium tabular-nums">{sub}</span>}
          </FactTile>
        </div>
      </div>
    );
  }

  const subDown = site.cloud ? null : site.download_mbps;
  const subUp = site.cloud ? null : site.upload_mbps;
  const gbit = inGbit(st.download_mbps, st.upload_mbps, subDown, subUp);
  const from = site.cloud ? measuredFrom(site, overview) : null;
  const note = site.cloud ? t("cloudPage.measuredHere") : undefined;
  const through = from ? t(from.via === "machine" ? "cloudPage.from" : "cloudPage.through", { name: from.name }) : undefined;
  const measured = measuredAge ? t("tiles.measuredAgo", { age: ago(measuredAge) }) : undefined;
  return (
    <div className="@container mb-[18px]">
      <div
        className={four ? "grid grid-cols-2 gap-2.5 @3xl:grid-cols-4" : "grid grid-cols-2 gap-2.5 @3xl:grid-cols-3"}
      >
        <SpeedTile label={t("tiles.download")} measured={st.download_mbps} subscribed={subDown} note={note} gbit={gbit} />
        <SpeedTile label={t("tiles.upload")} up measured={st.upload_mbps} subscribed={subUp} note={through ?? note} gbit={gbit} />
        {ping != null && (
          <FactTile valueClassName={oneLine} label={t("tiles.ping")} icon={<Gauge size={12} />} sub={st.server || undefined}>
            <span className="font-mono font-medium tabular-nums">{ping < 1 ? "<1" : Math.round(ping)}</span>
            <span className="text-xs font-normal text-default-400">ms</span>
          </FactTile>
        )}
        {st.isp ? (
          <FactTile valueClassName={oneLine} label={t("tiles.isp")} icon={<Building2 size={12} />} sub={measured} className={last}>
            <span className="truncate">{st.isp}</span>
          </FactTile>
        ) : (
          // No ISP reported: the age keeps a tile of its own (and the
          // server, when no Ping tile carries it).
          <FactTile
            valueClassName={oneLine}
            label={t("tiles.measured")}
            icon={<Clock size={12} />}
            sub={ping == null ? st.server || undefined : undefined}
            title={new Date(st.measured_at).toLocaleString(locale())}
            className={last}
          >
            <span className="truncate">{measuredAge ? ago(measuredAge) : "—"}</span>
          </FactTile>
        )}
      </div>
    </div>
  );
}
