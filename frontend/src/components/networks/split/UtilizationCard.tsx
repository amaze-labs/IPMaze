import { Check, Copy, Plus } from "lucide-react";

import type { NetworkUsage } from "@/api/schemas";
import { useCopyOnClick } from "@/components/common/CopyableValue";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { isFull, utilizationPercent } from "@/lib/utilization";

import { KIND_FILL } from "./AddressTable";
import { eyebrow } from "@/components/common/Section";

export interface UtilizationCardProps {
  usage: NetworkUsage;
  onAddHostAt: (ip: string | null) => void;
  /** Read-only scopes see "Add host here" disabled with an explanation. */
  canWrite?: boolean;
}

const fmt = (n: number) => n.toLocaleString();

export default function UtilizationCard({ usage, onAddHostAt, canWrite = true }: UtilizationCardProps) {
  const pct = utilizationPercent(usage);
  // #163: the pool is capacity. The DHCP clients are a solid segment
  // (`dhcp_leased`, capped at the pool), the leases still available the tint
  // (`dhcp_free`) — the backend's numbers, never re-derived here.
  const pool = usage.dhcp_free;

  const segments: { key: string; value: number; className: string; label: string }[] = [
    { key: "hosts", value: usage.hosts, className: KIND_FILL.host, label: usage.hosts === 1 ? "host" : "hosts" },
    { key: "vips", value: usage.vips, className: KIND_FILL.vip, label: usage.vips === 1 ? "VIP" : "VIPs" },
    { key: "appliances", value: usage.appliances, className: KIND_FILL.appliance, label: usage.appliances === 1 ? "appliance" : "appliances" },
    { key: "gateway", value: usage.gateway, className: KIND_FILL.gateway, label: "gateway" },
    { key: "reserved", value: usage.reserved, className: KIND_FILL.reserved, label: "reserved" },
    { key: "reservations", value: usage.reservations, className: KIND_FILL.reservation, label: usage.reservations === 1 ? "reservation" : "reservations" },
    {
      key: "dhcp",
      value: usage.dhcp_leased,
      className: KIND_FILL.dhcp,
      label: usage.dhcp_leased === 1 ? "DHCP client" : "DHCP clients",
    },
    { key: "pool", value: pool, className: KIND_FILL.pool, label: "DHCP pool free" },
  ];

  return (
    // Side by side only when the PANE is wide enough (container query, like
    // FactTiles): the viewport says nothing once the list pane takes 380px.
    // The container is the section's content box, 48px inside the pane, so
    // @2xl (672px) here is a ~720px pane: 1366px and up.
    <div className="@container">
      <div className="grid gap-5 @2xl:grid-cols-[minmax(0,1fr)_auto] @2xl:items-center">
        <div className="min-w-0">
          <div className="flex items-baseline gap-2 mb-2.5 flex-wrap">
            <span className="font-mono tabular-nums text-xl font-medium tracking-tight">{pct}%</span>
            <span className="text-sm text-default-400">
              of <span className="font-mono tabular-nums">{fmt(usage.usable)}</span> usable addresses used
            </span>
          </div>

          <div
            className="h-2 rounded-full overflow-hidden flex gap-px bg-content3"
            role="img"
            aria-label={`${pct}% of ${usage.usable} usable addresses used`}
          >
            {segments.map((s) =>
              s.value > 0 ? (
                <span
                  key={s.key}
                  className={`block h-full ${s.className}`}
                  style={{ flexGrow: s.value, flexBasis: 0 }}
                  title={`${fmt(s.value)} ${s.label}`}
                />
              ) : null
            )}
            {/* The rest of the track is free: transparent over bg-content3. */}
            {usage.free > 0 && <span className="block h-full" style={{ flexGrow: usage.free, flexBasis: 0 }} />}
          </div>

          <div className="flex flex-wrap gap-x-4 gap-y-1.5 mt-2.5 text-xs text-default-400">
            {segments.filter((s) => s.key !== "dhcp" && s.key !== "pool").map((s) =>
              s.value > 0 ? <LegendItem key={s.key} dot={s.className} count={s.value} label={s.label} /> : null
            )}
            <LegendItem dot={KIND_FILL.free} count={usage.free} label="free" />
            {/* A pool-less network's DHCP clients have nothing to lease from:
                the count stays visible so they don't vanish silently. */}
            {(usage.dhcp_pool > 0 || usage.dhcp_clients > 0) && (
              <LegendItem
                dot={KIND_FILL.dhcp}
                count={usage.dhcp_clients}
                label={usage.dhcp_clients === 1 ? "DHCP client" : "DHCP clients"}
              />
            )}
            {usage.dhcp_pool > 0 && (
              <LegendItem
                dot={KIND_FILL.pool}
                count={usage.dhcp_free}
                label={`DHCP pool free (of ${fmt(usage.dhcp_pool)})`}
              />
            )}
          </div>
        </div>

        <NextFree
          ip={usage.next_ip}
          full={isFull(usage)}
          dhcpFree={usage.dhcp_free}
          onAddHostAt={onAddHostAt}
          canWrite={canWrite}
        />
      </div>
    </div>
  );
}

function LegendItem({ dot, count, label }: { dot: string; count: number; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <i className={`inline-block w-2 h-2 rounded-[2px] ${dot}`} aria-hidden />
      <b className="font-mono tabular-nums font-medium text-foreground">{fmt(count)}</b>
      {label}
    </span>
  );
}

function NextFree({
  ip,
  full,
  dhcpFree,
  onAddHostAt,
  canWrite,
}: {
  ip: string | null;
  /** The backend's `full` (#163): no static address AND no lease left. */
  full: boolean;
  dhcpFree: number;
  onAddHostAt: (ip: string | null) => void;
  canWrite: boolean;
}) {
  const { copied, copy } = useCopyOnClick(ip ?? "");

  return (
    <div
      className={
        "rounded-2xl border p-4 flex flex-col gap-2 @2xl:min-w-[250px] " +
        (ip
          ? "border-primary/30 bg-primary/[0.08]"
          : full
            ? "border-danger/30 bg-danger/[0.06]"
            : "border-secondary/30 bg-secondary/[0.06]")
      }
    >
      <span className={eyebrow}>Next free</span>
      {ip ? (
        <>
          <span className="font-mono tabular-nums text-[22px] leading-tight font-medium tracking-tight">{ip}</span>
          <div className="flex gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={copy}
              startContent={copied ? <Check size={13} className="text-success" /> : <Copy size={13} />}
            >
              {copied ? "Copied" : "Copy"}
            </Button>
            <ReadOnlyTooltip show={!canWrite}>
              <Button
                variant="primary"
                size="sm"
                isDisabled={!canWrite}
                onPress={() => onAddHostAt(ip)}
                startContent={<Plus size={13} />}
              >
                Add host here
              </Button>
            </ReadOnlyTooltip>
          </div>
        </>
      ) : full ? (
        <>
          <span className="text-base font-medium text-danger">Network is full</span>
          <span className="text-xs text-default-400">Grow the prefix or free an address.</span>
        </>
      ) : (
        <>
          <span className="text-base font-medium">
            No static address left · {fmt(dhcpFree)} DHCP {dhcpFree === 1 ? "lease" : "leases"} available
          </span>
          <span className="text-xs text-default-400">Shrink the DHCP pool or free an address for a static host.</span>
        </>
      )}
    </div>
  );
}

/** Placeholder with the card's footprint while `usage` loads. */
export function UtilizationCardSkeleton() {
  return (
    <div className="@container" aria-busy="true">
      <div className="grid gap-5 @2xl:grid-cols-[minmax(0,1fr)_auto] @2xl:items-center">
        <div className="flex flex-col gap-3">
          <div className="h-6 w-64 max-w-full rounded-medium bg-content2/60 animate-pulse" />
          <div className="h-2 rounded-full bg-content2/60 animate-pulse" />
          <div className="h-4 w-80 max-w-full rounded-medium bg-content2/60 animate-pulse" />
        </div>
        <div className="h-[104px] @2xl:w-[250px] rounded-2xl bg-content2/60 animate-pulse" />
      </div>
    </div>
  );
}
