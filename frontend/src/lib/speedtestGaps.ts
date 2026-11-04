/**
 * Speedtest history → chart series with the reporting gaps made explicit
 * (spec §3.3 item 6). Pure: no React, no I/O.
 *
 * A gap is any interval between two consecutive runs longer than
 * GAP_FACTOR × the median spacing of the whole history. The median, not a
 * fixed hour, so an agent set to AGENT_INTERVAL_SECONDS=900 or =21600 gets
 * the same treatment, and a handful of long silences can't drag the
 * threshold up the way a mean would. One null point is inserted in the
 * middle of each gap; with `connectNulls={false}` the line breaks there
 * instead of drawing a straight segment across hours nobody measured.
 */
import type { SiteSpeedtest } from "@/api/schemas";
import i18n from "@/i18n";

export const GAP_FACTOR = 2;

export interface ChartPoint {
  /** Epoch ms. */
  t: number;
  /** Mbit/s; null on a gap marker. */
  down: number | null;
  up: number | null;
  ping: number | null;
}

export interface ReportingGap {
  /** Last run before and first run after the silence, epoch ms. */
  from: number;
  to: number;
  /** Length for the chart: whole minutes below one hour (`45 min`), whole
   *  hours from there (`12 h`). */
  label: string;
}

const MIN_MS = 60 * 1000;
const HOUR_MS = 60 * MIN_MS;

/** `45 min` below an hour, `12 h` from there (rounded, never 0). */
export function gapLabel(ms: number): string {
  if (ms < HOUR_MS) return i18n.t("sites:format.gapMinutes", { n: Math.max(1, Math.round(ms / MIN_MS)) });
  return i18n.t("sites:format.gapHours", { n: Math.max(1, Math.round(ms / HOUR_MS)) });
}

/** `history` in any order (the API answers newest-first). Returns the
 *  samples ascending, the chart data (samples + one null point per gap)
 *  and the gaps themselves. Fewer than three samples have no meaningful
 *  median spacing, so no gaps are reported for them. */
export function withGaps(history: SiteSpeedtest[]): {
  samples: ChartPoint[];
  data: ChartPoint[];
  gaps: ReportingGap[];
} {
  const samples = history
    .map((s) => ({
      t: Date.parse(s.measured_at),
      down: s.download_mbps,
      up: s.upload_mbps,
      ping: s.ping_ms ?? null,
    }))
    .filter((p) => Number.isFinite(p.t))
    .sort((a, b) => a.t - b.t);

  const gaps: ReportingGap[] = [];
  if (samples.length < 3) return { samples, data: samples, gaps };

  const spacings = samples.slice(1).map((p, i) => p.t - samples[i].t).sort((a, b) => a - b);
  const median = spacings[spacings.length >> 1];
  if (!(median > 0)) return { samples, data: samples, gaps };

  const data: ChartPoint[] = [samples[0]];
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1];
    const cur = samples[i];
    if (cur.t - prev.t > GAP_FACTOR * median) {
      const span = cur.t - prev.t;
      gaps.push({ from: prev.t, to: cur.t, label: gapLabel(span) });
      data.push({ t: prev.t + (cur.t - prev.t) / 2, down: null, up: null, ping: null });
    }
    data.push(cur);
  }
  return { samples, data, gaps };
}
