/**
 * Live 1-hop connection preview for the wiring editor.
 *
 * A small, self-contained SVG mini-diagram: the focal device (the appliance or
 * host being edited) in the center, with an edge to each connected neighbor
 * (labeled with the remote port/interface). Bonds render as a grouped cluster
 * with a single labeled aggregate edge when the whole bond is connected.
 *
 * The component is purely presentational and theme-aware: it draws with
 * `currentColor` inside token-coloured groups, with no hardcoded hex. Wires use
 * the front-panel legend (FrontPanel.tsx): to a host `text-success`, to an
 * appliance `text-appliance`, a bond's aggregate LAG edge `text-lag` —
 * categorical, never the accent.
 * It's intentionally data-shape-agnostic (a normalized model) so the future
 * full Infrastructure diagram can reuse the same primitives.
 */

import { useTranslation } from "react-i18next";

interface Neighbor {
  id: string;
  name: string;
}

export interface PreviewMember {
  id: string;
  /** e.g. "Port 5" or "eth0". */
  label: string;
  bondId?: string | null;
  /** The 1-hop neighbor this member is cabled to, if any. `virtual` marks a
   *  logical connection (bridge attachment / intra-host bridge) — rendered as
   *  a dashed edge instead of a solid cable. `kind` says what the neighbor
   *  is; when omitted it is inferred (see `peerKindOf`). */
  peer?: {
    /** Two devices may have the same name (#656). */
    deviceId: string;
    deviceName: string;
    portLabel: string;
    virtual?: boolean;
    kind?: PeerKind;
  } | null;
}

export type PeerKind = "host" | "appliance";

export interface PreviewBond {
  id: string;
  name: string;
  mode: string;
  memberIds: string[];
  /** Set when the whole bond is cabled to one peer device (aggregate edge). */
  peerDevice?: Neighbor | null;
}

export interface ConnectionPreviewProps {
  focalName: string;
  focalKind: "appliance" | "host";
  members: PreviewMember[];
  bonds: PreviewBond[];
}

// A normalized left-side row + its (optional) edge to a neighbor.
interface Row {
  key: string;
  label: string;
  indent: boolean;
  muted: boolean;
  edgeTo?: Neighbor;
  edgeLabel?: string; // remote port/interface, or "LAG"
  edgeVirtual?: boolean; // logical (bridge) connection → dashed edge
  edgeKind?: PeerKind; // what the neighbor is → the wire's colour
}

/** What a member's neighbor is. An explicit `kind` wins; otherwise a virtual
 *  (bridge) peer is always a host — an interface of this host or the node a
 *  VM is attached to — and a physical cable from a host can only end on an
 *  appliance port (host-to-host cables are not drawn here). An appliance's
 *  cable with no `kind` is ambiguous and falls back to "appliance". */
function peerKindOf(peer: NonNullable<PreviewMember["peer"]>): PeerKind {
  if (peer.kind) return peer.kind;
  return peer.virtual ? "host" : "appliance";
}

function neighborOf(peer: PreviewMember["peer"]): Neighbor | undefined {
  return peer ? { id: peer.deviceId, name: peer.deviceName } : undefined;
}

const EDGE_CLASS: Record<PeerKind | "lag", string> = {
  host: "text-success",
  appliance: "text-appliance",
  lag: "text-lag",
};

const VIEW_W = 520;
const FOCAL_X = 8;
const FOCAL_W = 196;
const NEIGH_W = 196;
const NEIGH_X = VIEW_W - NEIGH_W - 8;
const HEADER_H = 26;
const ROW_H = 17;
const TOP = 8;
const NEIGH_H = 34;
const NEIGH_GAP = 10;

export function ConnectionPreview({
  focalName,
  focalKind,
  members,
  bonds,
}: ConnectionPreviewProps) {
  const { t } = useTranslation("appliances");
  const memberById = new Map(members.map((m) => [m.id, m]));

  // Build the left-side rows (bonds + their members first, then standalone
  // connected members) and collect edges.
  const rows: Row[] = [];

  for (const bond of bonds) {
    const aggregate = !!bond.peerDevice;
    rows.push({
      key: `bond-${bond.id}`,
      label: `${bond.name} · ${bond.mode}`,
      indent: false,
      muted: false,
      edgeTo: bond.peerDevice ?? undefined,
      edgeLabel: aggregate ? "LAG" : undefined,
    });
    for (const mid of bond.memberIds) {
      const m = memberById.get(mid);
      if (!m) continue;
      rows.push({
        key: `m-${m.id}`,
        label: m.label,
        indent: true,
        muted: true,
        // If the bond isn't aggregate-connected, surface any individual cable.
        edgeTo: aggregate ? undefined : neighborOf(m.peer),
        edgeLabel: aggregate ? undefined : m.peer?.portLabel,
        edgeVirtual: aggregate ? undefined : m.peer?.virtual,
        edgeKind:
          aggregate || !m.peer ? undefined : peerKindOf(m.peer),
      });
    }
  }

  // Standalone members (not in a bond) that are connected.
  for (const m of members) {
    if (m.bondId) continue;
    if (!m.peer) continue;
    rows.push({
      key: `m-${m.id}`,
      label: m.label,
      indent: false,
      muted: false,
      edgeTo: neighborOf(m.peer),
      edgeLabel: m.peer.portLabel,
      edgeVirtual: m.peer.virtual,
      edgeKind: peerKindOf(m.peer),
    });
  }

  // Distinct neighbor devices, in first-seen order.
  const neighbors: Neighbor[] = [];
  const neighborIndex = (of: Neighbor) => neighbors.findIndex((n) => n.id === of.id);
  for (const r of rows) {
    if (r.edgeTo && neighborIndex(r.edgeTo) < 0) neighbors.push(r.edgeTo);
  }

  const connectedMemberCount = members.filter(
    (m) => m.peer || m.bondId,
  ).length;
  const otherCount = members.length - connectedMemberCount;

  if (rows.length === 0) {
    return (
      <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-6 text-center text-xs text-default-500">
        {focalKind === "host" ? t("preview.emptyHost") : t("preview.emptyAppliance")}
      </div>
    );
  }

  const focalH = HEADER_H + rows.length * ROW_H + 8;
  const neighborsH =
    neighbors.length * NEIGH_H + Math.max(0, neighbors.length - 1) * NEIGH_GAP;
  // Both columns start at TOP: the box is as tall as the taller one plus a
  // margin above and below, or its last row (a bond's last member) is cut.
  const height = Math.max(focalH, neighborsH) + TOP * 2;

  const rowY = (i: number) => TOP + HEADER_H + i * ROW_H + ROW_H / 2;
  const neighborY = (j: number) =>
    TOP + j * (NEIGH_H + NEIGH_GAP) + NEIGH_H / 2;

  return (
    <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-2">
      {/* Never drawn narrower than its viewBox: on a phone it scrolls
          sideways at 1:1 instead of shrinking its text to ~7px. */}
      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${VIEW_W} ${height}`}
          width="100%"
          role="img"
          aria-label={t("preview.aria")}
          className="block"
          style={{ minWidth: VIEW_W }}
        >
          {/* Edges (behind nodes) */}
          <g>
            {rows.map((r, i) => {
              if (!r.edgeTo) return null;
              const j = neighborIndex(r.edgeTo);
              if (j < 0) return null;
              const x1 = FOCAL_X + FOCAL_W;
              const y1 = rowY(i);
              const x2 = NEIGH_X;
              const y2 = neighborY(j);
              const mx = (x1 + x2) / 2;
              const aggregate = r.edgeLabel === "LAG";
              const tone = EDGE_CLASS[aggregate ? "lag" : (r.edgeKind ?? "appliance")];
              return (
                <g key={`edge-${r.key}`} className={tone}>
                  <path
                    d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                    fill="none"
                    stroke="currentColor"
                    strokeOpacity={0.55}
                    strokeWidth={aggregate ? 2.5 : 1.25}
                    strokeDasharray={r.edgeVirtual ? "4 3" : undefined}
                  />
                  {r.edgeLabel && (
                    <text
                      x={mx}
                      y={(y1 + y2) / 2 - 3}
                      textAnchor="middle"
                      fill="currentColor"
                      fillOpacity={0.85}
                      style={{ fontSize: 8 }}
                    >
                      {r.edgeLabel}
                    </text>
                  )}
                </g>
              );
            })}
          </g>

          {/* Focal node */}
          <g className="text-foreground">
            <rect
              x={FOCAL_X}
              y={TOP}
              width={FOCAL_W}
              height={focalH}
              rx={10}
              fill="currentColor"
              fillOpacity={0.04}
              stroke="currentColor"
              strokeOpacity={0.18}
            />
            <text
              x={FOCAL_X + 12}
              y={TOP + 17}
              fill="currentColor"
              style={{ fontSize: 11, fontWeight: 600 }}
            >
              {focalName}
            </text>
            <text
              x={FOCAL_X + FOCAL_W - 12}
              y={TOP + 17}
              textAnchor="end"
              fill="currentColor"
              fillOpacity={0.45}
              style={{ fontSize: 8 }}
            >
              {t(`preview.kind.${focalKind}`)}
            </text>
            {rows.map((r, i) => {
              const isBond = r.key.startsWith("bond-");
              return (
                <text
                  key={`row-${r.key}`}
                  x={FOCAL_X + 12 + (r.indent ? 12 : 0)}
                  y={rowY(i) + 3}
                  fill="currentColor"
                  fillOpacity={r.muted ? 0.5 : 0.9}
                  style={{
                    fontSize: 9.5,
                    fontFamily: isBond ? undefined : "var(--font-mono, monospace)",
                    fontWeight: isBond ? 600 : 400,
                  }}
                  className={isBond ? "text-secondary" : undefined}
                >
                  {r.indent ? "↳ " : ""}
                  {r.label}
                </text>
              );
            })}
          </g>

          {/* Neighbor nodes */}
          {neighbors.map(({ id, name }, j) => {
            const y = TOP + j * (NEIGH_H + NEIGH_GAP);
            return (
              <g key={`n-${id}`} className="text-foreground">
                <rect
                  x={NEIGH_X}
                  y={y}
                  width={NEIGH_W}
                  height={NEIGH_H}
                  rx={9}
                  fill="currentColor"
                  fillOpacity={0.04}
                  stroke="currentColor"
                  strokeOpacity={0.18}
                />
                <text
                  x={NEIGH_X + 12}
                  y={y + NEIGH_H / 2 + 3.5}
                  fill="currentColor"
                  fillOpacity={0.9}
                  style={{ fontSize: 10, fontWeight: 500 }}
                >
                  {name}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {otherCount > 0 && (
        <p className="text-[10px] text-default-400 text-center pt-1">
          {focalKind === "host"
            ? t("preview.otherInterfaces", { count: otherCount })
            : t("preview.otherPorts", { count: otherCount })}
        </p>
      )}
    </div>
  );
}
