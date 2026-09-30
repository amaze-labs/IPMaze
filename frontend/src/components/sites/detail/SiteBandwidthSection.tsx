import { type CSSProperties, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity } from "lucide-react";
import { format } from "date-fns";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import type { Site, SiteSpeedtest } from "@/api/schemas";
import { listSiteSpeedtests } from "@/api/endpoints/sites";
import { DetailsSection } from "@/components/common/DetailsSection";
import { GBIT_THRESHOLD_MBPS, formatMbps } from "@/lib/siteFormat";
import { cn } from "@/lib/utils";
import { SiteSpeedtestTable } from "./SiteSpeedtestTable";
import { type ChartPoint, withGaps } from "@/lib/speedtestGaps";

// Line colours are fixed (download blue / upload red) on purpose: the
// semantic association is stronger than the accent palette, and a
// user-picked accent could collide with the chart's two lines. Checked
// against both surfaces (CVD ΔE 26.7, contrast ≥ 3:1 light and dark).
const DOWNLOAD_COLOR = "#3B82F6";
const UPLOAD_COLOR = "#EF4444";

type View = "chart" | "table";

export interface SiteBandwidthSectionProps {
  /** The site: its id keys the history query, `download_mbps` /
   *  `upload_mbps` (the subscription) draw the dashed reference lines. */
  site: Pick<Site, "id" | "download_mbps" | "upload_mbps">;
}

/**
 * §3.3 item 6 — 30 days of speedtests on one Mbit/s axis. Where the agent
 * did not report, the lines break (a null point in the gap, see
 * `withGaps`) and the silence is shaded, instead of a straight segment that
 * would claim measurements nobody took. Chart | Table toggle; an empty
 * state when the agent has never reported.
 */
export function SiteBandwidthSection({ site }: SiteBandwidthSectionProps) {
  // Retention is enforced server-side (30 d, pruned on every agent
  // report), so ask for up to 1000 rows and trust the API's window.
  const historyQuery = useQuery({
    queryKey: ["site-speedtests", site.id, "history"],
    queryFn: () => listSiteSpeedtests(site.id, { limit: 1000 }),
    refetchInterval: 60_000,
  });
  const [view, setView] = useState<View>("chart");
  const history = historyQuery.data;
  const series = useMemo(() => withGaps(history ?? []), [history]);

  const hasData = series.samples.length > 0;
  return (
    <DetailsSection
      title="Bandwidth, 30 days"
      icon={<Activity size={12} />}
      rightSlot={hasData ? <ViewToggle value={view} onChange={setView} /> : undefined}
    >
      {historyQuery.isLoading ? (
        <div className="h-[240px] rounded-2xl bg-content2/40 animate-pulse" aria-busy="true" />
      ) : historyQuery.isError ? (
        <p className="text-xs text-danger">Couldn't load the history: {(historyQuery.error as Error).message}</p>
      ) : !hasData ? (
        <p className="text-xs text-default-400">
          No history — the agent has never reported. The chart appears after the first run; retention is 30 days.
        </p>
      ) : (
        <Body site={site} series={series} view={view} history={history ?? []} />
      )}
    </DetailsSection>
  );
}

function Body({
  site,
  series,
  view,
  history,
}: {
  site: SiteBandwidthSectionProps["site"];
  series: ReturnType<typeof withGaps>;
  view: View;
  history: SiteSpeedtest[];
}) {
  const { data, gaps, samples } = series;
  const subDown = site.download_mbps ?? null;
  const subUp = site.upload_mbps ?? null;
  const y = useMemo(
    () => yScale(Math.max(subDown ?? 0, subUp ?? 0, ...samples.map((p) => Math.max(p.down ?? 0, p.up ?? 0)))),
    [samples, subDown, subUp]
  );
  const gbit = y.top >= GBIT_THRESHOLD_MBPS;
  const median = (k: "down" | "up") => {
    const a = samples.map((p) => p[k] as number).sort((x, y) => x - y);
    return formatMbps(a[a.length >> 1], gbit);
  };

  return (
    <div className="space-y-3">
      <p className="text-[11px] text-default-400">
        <span className="font-mono tabular-nums">{samples.length}</span> runs · median{" "}
        <span className="font-mono tabular-nums text-default-500">
          {median("down")}↓ {median("up")}↑
        </span>
        {gaps.length > 0 && (
          <>
            {" "}· <span className="font-mono tabular-nums">{gaps.length}</span> gap{gaps.length === 1 ? "" : "s"} in reporting
          </>
        )}
      </p>

      {view === "table" ? (
        <SiteSpeedtestTable history={history} />
      ) : (
        <div className="h-[200px] sm:h-[240px] w-full text-default-400" role="img" aria-label="Download and upload over 30 days, Mbit per second">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 14, right: 60, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="currentColor" strokeOpacity={0.12} vertical={false} />
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                domain={["dataMin", "dataMax"]}
                tickFormatter={(ms: number) => format(ms, "d MMM")}
                stroke="currentColor"
                strokeOpacity={0.3}
                tick={{ fontSize: 10, fill: "currentColor" }}
                minTickGap={24}
              />
              <YAxis
                domain={[0, y.top]}
                ticks={y.ticks}
                width={44}
                stroke="currentColor"
                strokeOpacity={0.3}
                tick={{ fontSize: 10, fill: "currentColor" }}
                tickFormatter={(v: number) => (v === 0 ? "0" : formatMbps(v, gbit))}
              />
              {gaps.map((g) => (
                <ReferenceArea
                  key={g.from}
                  x1={g.from}
                  x2={g.to}
                  className="text-warning"
                  fill="currentColor"
                  fillOpacity={0.12}
                  label={{ value: `${g.hours} h no reports`, position: "insideBottom", fill: "currentColor", fontSize: 10 }}
                />
              ))}
              {subDown != null && <SubLine y={subDown} color={DOWNLOAD_COLOR} label={formatMbps(subDown, gbit)} />}
              {subUp != null && <SubLine y={subUp} color={UPLOAD_COLOR} label={formatMbps(subUp, gbit)} />}
              <Tooltip
                cursor={{ stroke: "currentColor", strokeOpacity: 0.3 }}
                content={({ active, payload }) => <ChartTip active={active} point={payload?.[0]?.payload as ChartPoint | undefined} />}
              />
              <Line type="linear" dataKey="down" name="Download" stroke={DOWNLOAD_COLOR} strokeWidth={1.5} dot={false} connectNulls={false} isAnimationActive={false} />
              <Line type="linear" dataKey="up" name="Upload" stroke={UPLOAD_COLOR} strokeWidth={1.5} dot={false} connectNulls={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-default-400">
        {view === "chart" && (
          <>
            <Swatch className="h-0.5 w-3.5 rounded-full" style={{ background: DOWNLOAD_COLOR }} label="Download" />
            <Swatch className="h-0.5 w-3.5 rounded-full" style={{ background: UPLOAD_COLOR }} label="Upload" />
            {(subDown != null || subUp != null) && <Swatch className="w-3.5 border-t-2 border-dashed border-default-400" label="subscribed" />}
            {gaps.length > 0 && <Swatch className="h-2.5 w-2.5 rounded-sm bg-warning/25" label="no reports" />}
          </>
        )}
        <span className="ml-auto">Mbit/s · retention 30 days</span>
      </div>
    </div>
  );
}

/** Round ticks (1 / 2 / 2.5 / 5 × 10ⁿ Mbit/s, 3–5 of them) under a top 8%
 *  above the highest value, so a line at the subscription never sits on
 *  the frame. */
function yScale(max: number): { top: number; ticks: number[] } {
  const top = Math.max(max, 1) * 1.08;
  const mag = 10 ** Math.floor(Math.log10(top / 4));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => top / s <= 5) ?? 10 * mag;
  return { top, ticks: Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => i * step) };
}

function SubLine({ y, color, label }: { y: number; color: string; label: string }) {
  return (
    <ReferenceLine
      y={y}
      stroke={color}
      strokeOpacity={0.75}
      strokeWidth={1.25}
      strokeDasharray="5 4"
      label={{ value: `${label} sub.`, position: "right", fill: "currentColor", fontSize: 10 }}
    />
  );
}

function ChartTip({ active, point }: { active?: boolean; point?: ChartPoint }) {
  // The gap markers carry no values: nothing to say about them.
  if (!active || !point || point.down == null) return null;
  const row = (label: string, v: number | null, color?: string) => (
    <div className="flex items-center justify-between gap-4">
      <span className="inline-flex items-center gap-1.5 text-default-500">
        {color && <span className="h-0.5 w-2.5 rounded-full" style={{ background: color }} />}
        {label}
      </span>
      <span className="font-mono tabular-nums text-foreground">{v == null ? "—" : v.toFixed(1)}</span>
    </div>
  );
  return (
    <div className="min-w-[10rem] rounded-medium border border-foreground/[0.08] bg-content1/95 px-3 py-2 text-xs shadow-lg backdrop-blur-xl space-y-0.5">
      <div className="flex justify-between gap-4 text-default-400 mb-1">
        <span className="font-mono tabular-nums">{format(point.t, "d MMM HH:mm")}</span>
        <span>Mbit/s</span>
      </div>
      {row("Download", point.down, DOWNLOAD_COLOR)}
      {row("Upload", point.up, UPLOAD_COLOR)}
      {row("Ping, ms", point.ping)}
    </div>
  );
}

function Swatch({ className, style, label }: { className: string; style?: CSSProperties; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <i aria-hidden className={cn("inline-block", className)} style={style} />
      {label}
    </span>
  );
}

function ViewToggle({ value, onChange }: { value: View; onChange: (v: View) => void }) {
  return (
    <div role="group" aria-label="Chart or table" className="inline-flex items-center gap-0.5 rounded-full border border-foreground/[0.08] bg-foreground/[0.03] p-0.5">
      {(["chart", "table"] as const).map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={v === value}
          onClick={() => onChange(v)}
          className={cn(
            "h-6 rounded-full px-2.5 text-[11px] font-medium transition-colors",
            "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60",
            v === value ? "bg-primary/15 text-foreground" : "text-default-500 hover:text-foreground"
          )}
        >
          {v === "chart" ? "Chart" : "Table"}
        </button>
      ))}
    </div>
  );
}
