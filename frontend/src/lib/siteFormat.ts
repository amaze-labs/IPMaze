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

/** Speeds at or above this many Mbit/s read in Gbit/s (spec §3.2). */
export const GBIT_THRESHOLD_MBPS = 10_000;

/** A speedtest older than this is shown in the warning tone. */
export const SPEEDTEST_STALE_MS = 2 * 60 * 60 * 1000;

const MIN_MS = 60 * 1000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;

/** Compact link speed: `912`, `4.7`, or `8.93G` / `10G` in Gbit/s. `gbit`
 *  defaults to the value's own size; pass it to put several values of one
 *  line on the same unit (a 10G site reads `8.93G / 10G`, not `8930 / 10G`). */
export function formatMbps(n: number, gbit: boolean = n >= GBIT_THRESHOLD_MBPS): string {
  if (!Number.isFinite(n)) return "—";
  if (gbit) return `${+(n / 1000).toFixed(2)}G`;
  return n < 10 ? `${+n.toFixed(1)}` : `${Math.round(n)}`;
}

/** `45.78 N 8.79 E` — two decimals is ~1 km, enough to say where; a copy
 *  button next to it carries the full precision. */
export function formatCoords(lat: number, lon: number): string {
  const h = (v: number, pos: string, neg: string) => `${Math.abs(v).toFixed(2)} ${v < 0 ? neg : pos}`;
  return `${h(lat, "N", "S")} ${h(lon, "E", "W")}`;
}

/** Elapsed time in the cards' words: `just now`, `12 min`, `5 h`, `3 d`.
 *  Floors, so the label never says more time has passed than has; a
 *  timestamp in the future (clock skew) reads `just now`. */
export function formatAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < MIN_MS) return "just now";
  if (ms < HOUR_MS) return `${Math.floor(ms / MIN_MS)} min`;
  if (ms < DAY_MS) return `${Math.floor(ms / HOUR_MS)} h`;
  return `${Math.floor(ms / DAY_MS)} d`;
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
 *  Null when the site has no speedtest — the caller prints "No speedtest"
 *  (or nothing, when `speedtestAge` says `off`). */
export function linkLine(site: Site): LinkLine | null {
  const st = site.latest_speedtest;
  if (!st) return null;
  const subDown = site.download_mbps ?? null;
  const subUp = site.upload_mbps ?? null;
  const values = [st.download_mbps, st.upload_mbps, subDown ?? 0, subUp ?? 0];
  const gbit = Math.max(...values) >= GBIT_THRESHOLD_MBPS;
  const ping = st.ping_ms ?? null;
  return {
    down: formatMbps(st.download_mbps, gbit),
    up: formatMbps(st.upload_mbps, gbit),
    ping: ping == null ? null : ping < 1 ? "<1 ms" : `${Math.round(ping)} ms`,
    subscribedDown: subDown == null ? null : formatMbps(subDown, gbit),
    subscribedUp: subUp == null ? null : formatMbps(subUp, gbit),
    unit: gbit ? "Gbit/s" : "Mbit/s",
  };
}

export type SpeedtestTone = "fresh" | "stale" | "none" | "off";

/** The photo-band chip: how long ago the latest speedtest ran. `none` ("No
 *  speedtest") when the site has none; `stale` past 2 h. `off` (empty label)
 *  when it has none AND no agent is expected there (#180): the caller shows
 *  nothing — no chip, no set-up panel, no "No speedtest". This is the ONE
 *  place that decides it; as soon as a speedtest exists the flag no longer
 *  matters (data wins over the flag). */
export function speedtestAge(
  site: Site,
  now: number | Date,
): { label: string; tone: SpeedtestTone } {
  if (!site.latest_speedtest && !site.speedtest_expected) return { label: "", tone: "off" };
  const age = ageOf(site.latest_speedtest?.measured_at, now);
  if (age == null) return { label: "No speedtest", tone: "none" };
  return { label: formatAge(age), tone: age > SPEEDTEST_STALE_MS ? "stale" : "fresh" };
}

export type PublicAddressSource = "subscribed" | "reported";

/** The site's public address and where it comes from. The subscribed
 *  `public_subnet` wins over the reported `current_public_ip` (it is what the
 *  operator declared; the reported IP is an observation). `reported` makes no
 *  claim about who sent it — the speedtest agent, an IP-only probe or a
 *  script all write the same field (#182). `age` is set only for the
 *  reported source, when the report time is known. Null when neither is
 *  recorded. */
export function publicAddress(
  site: Site,
  now: number | Date = Date.now(),
): { value: string; source: PublicAddressSource; age?: string } | null {
  const subnet = site.public_subnet?.trim();
  if (subnet) return { value: subnet, source: "subscribed" };
  const ip = site.current_public_ip?.trim();
  if (!ip) return null;
  const age = ageOf(site.public_ip_updated_at, now);
  return age == null
    ? { value: ip, source: "reported" }
    : { value: ip, source: "reported", age: formatAge(age) };
}
