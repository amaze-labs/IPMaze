/**
 * Formatting for the site cards and the site detail (spec §3.2 / §3.3).
 * Pure: no React, no I/O. Anything time-relative takes `now` as a parameter
 * so it can be pinned in a check.
 *
 * Link speeds here are the compact form the card's mono link line prints
 * (`912↓ / 1000`, `8.93G↓ / 10G`): Mbit/s unit-less, Gbit/s with a `G`,
 * switching at `GBIT_THRESHOLD_MBPS`. The caller says the unit once for the
 * whole line (a caption, a tooltip, a column header).
 */
import type { Site } from "@/api/schemas";
import i18n from "@/i18n";
import { regionPlaces } from "@/lib/cloudRegions";
import { shortAgo } from "@/lib/shortAgo";

/** Speeds at or above this many Mbit/s read in Gbit/s (spec §3.2). */
export const GBIT_THRESHOLD_MBPS = 10_000;

/** A speedtest older than this is `stale` (a warning) on a site that
 *  expects an agent, `old` (just its age) on one that doesn't. */
const SPEEDTEST_STALE_MS = 2 * 60 * 60 * 1000;

/** Compact link speed: `912`, `4.7`, or `8.93G` / `10G` in Gbit/s. `gbit`
 *  defaults to the value's own size; pass it to put several values of one
 *  line on the same unit (a 10G site reads `8.93G / 10G`, not `8930 / 10G`). */
export function formatMbps(n: number, gbit: boolean = n >= GBIT_THRESHOLD_MBPS): string {
  if (!Number.isFinite(n)) return "—";
  if (gbit) return `${+(n / 1000).toFixed(2)}G`;
  return n < 10 ? `${+n.toFixed(1)}` : `${Math.round(n)}`;
}

export interface SitePosition {
  lat: number;
  lon: number;
  /** From a cloud site's region, not recorded: say so, never print it. */
  estimated: boolean;
  /** The city (or area) the estimate is in; null for a recorded position. */
  place: string | null;
}

/** Where the site is, or null when nothing says (#572): the one check
 *  before anything draws a map or prints coordinates. Recorded coordinates
 *  win; a cloud site without them is at its region's city (#717), when that
 *  region means one place. Computed here, never stored or sent. */
export function sitePosition(
  site: Pick<Site, "latitude" | "longitude" | "cloud" | "region">,
): SitePosition | null {
  if (site.latitude != null && site.longitude != null) {
    return { lat: site.latitude, lon: site.longitude, estimated: false, place: null };
  }
  const places = site.cloud ? regionPlaces(site.region) : [];
  if (places.length !== 1) return null;
  const [{ city, lat, lon }] = places;
  return { lat, lon, estimated: true, place: city };
}

/** `45.78 N 8.79 E` — two decimals is ~1 km, enough to say where; a copy
 *  button next to it carries the full precision. */
export function formatCoords(lat: number, lon: number): string {
  const h = (v: number, pos: string, neg: string) => `${Math.abs(v).toFixed(2)} ${v < 0 ? neg : pos}`;
  const c = (k: "n" | "s" | "e" | "w") => i18n.t(`sites:format.compass.${k}`);
  return `${h(lat, c("n"), c("s"))} ${h(lon, c("e"), c("w"))}`;
}

const toMs = (now: number | Date) => (typeof now === "number" ? now : now.getTime());

/** Age of an ISO timestamp at `now`, or null when it is missing / unparseable. */
function ageOf(iso: string | null | undefined, now: number | Date): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : toMs(now) - t;
}

export interface LinkLine {
  /** Latest measured download / upload, formatted. */
  down: string;
  up: string;
  /** `6 ms`, `<1 ms`, or null when the agent did not report a ping. */
  ping: string | null;
  /** Subscribed download / upload, formatted — null when not set. */
  subscribedDown: string | null;
  subscribedUp: string | null;
  /** The unit every number on the line is in (for a tooltip). */
  unit: "Mbit/s" | "Gbit/s";
}

/** The card's link line: latest speedtest vs subscription, one unit for the
 *  whole line (Gbit/s as soon as any of its values reaches 10 000 Mbit/s).
 *  Null when the site has no speedtest — the caller shows the subscription
 *  alone, or no line at all (#190). */
export function linkLine(site: Site): LinkLine | null {
  const st = site.latest_speedtest;
  if (!st) return null;
  // A cloud site has no subscribed speed to compare with (#717).
  const subDown = site.cloud ? null : (site.download_mbps ?? null);
  const subUp = site.cloud ? null : (site.upload_mbps ?? null);
  const values = [st.download_mbps, st.upload_mbps, subDown ?? 0, subUp ?? 0];
  const gbit = Math.max(...values) >= GBIT_THRESHOLD_MBPS;
  const ping = st.ping_ms ?? null;
  return {
    down: formatMbps(st.download_mbps, gbit),
    up: formatMbps(st.upload_mbps, gbit),
    ping: ping == null ? null : ping < 1 ? i18n.t("sites:format.pingUnder1") : i18n.t("sites:format.ping", { ms: Math.round(ping) }),
    subscribedDown: subDown == null ? null : formatMbps(subDown, gbit),
    subscribedUp: subUp == null ? null : formatMbps(subUp, gbit),
    unit: gbit ? "Gbit/s" : "Mbit/s",
  };
}

/** `fresh` within 2 h; `old` past 2 h with no agent expected (neutral: just
 *  the age); `stale` past 2 h on a site that expects an agent (warning);
 *  `missing` no speedtest at all on a site that expects one (warning). */
export type SpeedtestTone = "fresh" | "old" | "stale" | "missing";

export interface SpeedtestAge {
  /** `5m`, `3h`… — empty for `missing`. */
  label: string;
  tone: SpeedtestTone;
  /** True for the two tones the opt-in alert raises (`stale`, `missing`). */
  warning: boolean;
}

/** The speedtest freshness chip on the card band and the detail header.
 *  This is the ONE place that decides it (#190): speedtest data comes only
 *  from the agent, so it is shown only when it exists — no speedtest and no
 *  agent expected (`speedtest_expected` off, the default) is null: draw
 *  nothing, no chip, no "No speedtest". `speedtest_expected` is an opt-in
 *  alert: on, a missing (`missing`) or older-than-2-h (`stale`) speedtest
 *  is a warning; off, an old one just shows its age (`old`). */
export function speedtestAge(site: Site, now: number | Date): SpeedtestAge | null {
  const expected = site.speedtest_expected;
  const age = ageOf(site.latest_speedtest?.measured_at, now);
  if (age == null) return expected ? { label: "", tone: "missing", warning: true } : null;
  const label = shortAgo(toMs(now) - age, now);
  if (age <= SPEEDTEST_STALE_MS) return { label, tone: "fresh", warning: false };
  return expected ? { label, tone: "stale", warning: true } : { label, tone: "old", warning: false };
}

/** The chip's text for a `speedtestAge` result: "Reported 5m ago", or
 *  "No speedtest yet" for the expected agent that never reported. */
export function speedtestChipLabel(age: SpeedtestAge): string {
  if (age.tone === "missing") return i18n.t("sites:speedtest.chip.missing");
  return age.label === i18n.t("common:time.justNow")
    ? i18n.t("sites:speedtest.chip.reportedJustNow")
    : i18n.t("sites:speedtest.chip.reported", { age: age.label });
}

/** Its tooltip. `missing` / `stale` say why it is a warning: the site
 *  expects an agent (the opt-in in the site editor). */
export function speedtestChipTitle(age: SpeedtestAge): string {
  if (age.tone === "missing") return i18n.t("sites:speedtest.title.missing");
  const when =
    age.label === i18n.t("common:time.justNow")
      ? i18n.t("sites:speedtest.title.latestJustNow")
      : i18n.t("sites:speedtest.title.latest", { age: age.label });
  return age.tone === "stale" ? i18n.t("sites:speedtest.title.stale", { when }) : when;
}
