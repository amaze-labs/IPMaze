import { ArrowDown, ArrowUp, Building2, Clock, Gauge, Globe } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { Site } from "@/api/schemas";
import { CopyableValue } from "@/components/common/CopyableValue";
import { FactTile } from "@/components/common/FactTile";
import { GBIT_THRESHOLD_MBPS, formatMbps, publicAddress } from "@/lib/siteFormat";
import { shortAgo } from "@/lib/shortAgo";
import { locale } from "@/i18n";

export interface SiteFactTilesProps {
  site: Site;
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
  const { t } = useTranslation("sites");
  const pct = subscribed ? Math.round((measured / subscribed) * 100) : null;
  return (
    <FactTile
      valueClassName={oneLine}
      label={label}
      icon={up ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
      sub={
        pct == null ? (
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
 * Upload (each vs subscribed), Ping, Public address + age, ISP — Ping and
 * ISP only when the agent reported them; without an ISP its tile becomes
 * "Measured" (when, and against which server), so the age always has a
 * tile. Without a speedtest — speedtest data is shown only when it exists
 * (#190), never four zeros that read like an outage, never a set-up prompt
 * (that lives in the site editor) — the public address and the
 * subscription share the row, each "Not recorded · add" when empty.
 */
export function SiteFactTiles({
  site,
  onEdit,
  canWrite = false,
  now = Date.now(),
}: SiteFactTilesProps) {
  const { t } = useTranslation(["sites", "common"]);
  const st = site.latest_speedtest ?? null;
  const pub = publicAddress(site, now);
  const measuredAge = st ? shortAgo(st.measured_at, now) : null;
  const ago = (a: string) => (a === t("common:time.justNow") ? a : t("common:time.ago", { age: a }));
  const reportedIpAge = site.public_ip_updated_at && !Number.isNaN(Date.parse(site.public_ip_updated_at))
    ? shortAgo(site.public_ip_updated_at, now)
    : null;
  const ping = st?.ping_ms ?? null;
  // Five tiles with a ping, four without: the wide public tile (last on a
  // phone, spanning the row) only fills a hole in the five-tile grid. With
  // four, a phone gives the address and the last tile a row each (#523): a
  // half-width tile clipped the address ("198.51.100.2…").
  const five = ping != null;
  const wideOnPhone = "col-span-2 @3xl:col-span-1";

  const publicTile = (
    <FactTile
      valueClassName={oneLine}
      label={t("card.rows.public")}
      icon={<Globe size={12} />}
      className={st ? (five ? "order-last col-span-2 @3xl:order-none @3xl:col-span-1" : wideOnPhone) : undefined}
      empty={pub ? undefined : <NotRecorded onEdit={onEdit} canWrite={canWrite} />}
      sub={
        !pub
          ? undefined
          : pub.source === "reported"
            ? pub.age
              ? t("card.public.reportedAge", { age: ago(pub.age) })
              : t("card.public.reported")
            : site.current_public_ip
              ? reportedIpAge
                ? t("tiles.subscribedSeenAge", {
                    ip: inSubnetShort(site.current_public_ip, pub.value),
                    age: ago(reportedIpAge),
                  })
                : t("tiles.subscribedSeen", { ip: inSubnetShort(site.current_public_ip, pub.value) })
              : t("card.public.subscribed")
      }
    >
      {pub && (
        // The address copies itself, glyph after it (#205).
        <CopyableValue value={pub.value} kind={t("copyKinds.publicAddress")} glyphSize={12} className="font-mono text-[15.5px] font-medium tabular-nums hover:text-foreground" />
      )}
    </FactTile>
  );

  if (!st) {
    const down = site.download_mbps ?? null;
    const upMbps = site.upload_mbps ?? null;
    const subGbit = inGbit(down, upMbps);
    const fmt = (v: number | null) => (v == null ? "—" : formatMbps(v, subGbit));
    const sub = down != null || upMbps != null ? `${fmt(down)}↓ / ${fmt(upMbps)}↑` : null;
    return (
      <div className="@container mb-[18px]">
        {/* One per row until both fit whole (#523). */}
        <div className="grid grid-cols-1 gap-2.5 @md:grid-cols-2">
          {publicTile}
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

  const gbit = inGbit(st.download_mbps, st.upload_mbps, site.download_mbps, site.upload_mbps);
  const measured = measuredAge ? t("tiles.measuredAgo", { age: ago(measuredAge) }) : undefined;
  return (
    <div className="@container mb-[18px]">
      <div
        className={
          five
            ? "grid grid-cols-2 gap-2.5 @3xl:grid-cols-3 @5xl:grid-cols-5"
            : "grid grid-cols-2 gap-2.5 @3xl:grid-cols-4"
        }
      >
        <SpeedTile label={t("tiles.download")} measured={st.download_mbps} subscribed={site.download_mbps} gbit={gbit} />
        <SpeedTile label={t("tiles.upload")} up measured={st.upload_mbps} subscribed={site.upload_mbps} gbit={gbit} />
        {ping != null && (
          <FactTile valueClassName={oneLine} label={t("tiles.ping")} icon={<Gauge size={12} />} sub={st.server || undefined}>
            <span className="font-mono font-medium tabular-nums">{ping < 1 ? "<1" : Math.round(ping)}</span>
            <span className="text-xs font-normal text-default-400">ms</span>
          </FactTile>
        )}
        {publicTile}
        {st.isp ? (
          <FactTile valueClassName={oneLine} label={t("tiles.isp")} icon={<Building2 size={12} />} sub={measured} className={five ? undefined : wideOnPhone}>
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
            className={five ? undefined : wideOnPhone}
          >
            <span className="truncate">{measuredAge ? ago(measuredAge) : "—"}</span>
          </FactTile>
        )}
      </div>
    </div>
  );
}
