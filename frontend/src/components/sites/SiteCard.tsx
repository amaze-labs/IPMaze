import { Suspense, lazy } from "react";
import { Card, Pressable } from "@heroui/react";
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Boxes,
  Globe,
  MapPin,
  Network as NetworkIcon,
  Server,
  Waypoints,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";

import { Site, SiteVpn } from "@/api/schemas";
// MiniMap is code-split: see SiteDetailsPage for rationale.
const MiniMap = lazy(() =>
  import("@/components/map/MiniMap").then((m) => ({ default: m.MiniMap }))
);
import { formatBandwidth } from "@/lib/utils";

interface SiteCardProps {
  site: Site;
  networkCount: number;
  hostCount: number;
  vipCount: number;
  clusterCount: number;
  vpns: SiteVpn[];
  sitesById: Map<string, Site>;
  onEdit: (site: Site) => void;
  index?: number;
}

// Max number of VPN mini-cards stacked on the map before we collapse the
// overflow into a "+N more" pill — keeps the map readable on sites with
// many tunnels.
const MAX_VISIBLE_VPNS = 3;

export function SiteCard({
  site,
  networkCount,
  hostCount,
  vipCount,
  clusterCount,
  vpns,
  sitesById,
  onEdit,
  index = 0,
}: SiteCardProps) {
  const visibleVpns = vpns.slice(0, MAX_VISIBLE_VPNS);
  const extraVpns = vpns.length - visibleVpns.length;

  // Bandwidth display: prefer subscribed values (the user-declared
  // capacity). When BOTH subscribed values are unset and the
  // speedtest agent has reported at least once, fall back to the
  // latest measured numbers and surface a small "measured X ago"
  // subtitle so the source is unambiguous.
  const hasSubscribed =
    site.download_mbps != null && site.upload_mbps != null;
  const measured =
    !hasSubscribed && site.latest_speedtest != null
      ? site.latest_speedtest
      : null;
  const displayDown = hasSubscribed
    ? site.download_mbps
    : measured?.download_mbps ?? null;
  const displayUp = hasSubscribed
    ? site.upload_mbps
    : measured?.upload_mbps ?? null;

  // Public address chip: prefer the subscribed CIDR (`public_subnet`),
  // otherwise fall back to the egress IP refreshed by the speedtest
  // agent. The two have different semantics — CIDR vs single IP —
  // so the data model keeps them distinct; this is purely a display
  // fallback so a card without a declared subnet still surfaces the
  // best-available public address.
  const publicAddress = site.public_subnet
    ? { value: site.public_subnet, source: "subscribed" as const }
    : site.current_public_ip
    ? { value: site.current_public_ip, source: "agent" as const }
    : null;
  return (
    <div
      className="animate-slide-up"
      style={{
        animationDelay: `${Math.min(index * 50, 400)}ms`,
        animationFillMode: "backwards",
      }}
    >
      <Pressable onPress={() => onEdit(site)}>
        <Card
          role="button"
          tabIndex={0}
          className="touch-pan-y group !rounded-[28px] bg-content1/60 border border-foreground/[0.06] hover:border-primary/40 transition-[border-color,box-shadow] duration-300 ease-out overflow-hidden shadow-none hover:shadow-glow-sm w-full ring-inner-soft p-0 gap-0 cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {/* Map */}
          <div className="aspect-[16/9] w-full overflow-hidden relative bg-content2">
            <Suspense
              fallback={<div className="h-full w-full bg-content2/40 animate-pulse" />}
            >
              <MiniMap latitude={site.latitude} longitude={site.longitude} />
            </Suspense>

            {/* coords floating chip — top-left, content1/foreground tokens so it
                flips automatically between dark and light mode */}
            <div className="absolute top-3 left-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-content1/70 backdrop-blur-md border border-foreground/[0.08] text-[10px] font-mono text-foreground ring-inner-soft">
              <MapPin size={10} className="text-primary-400" />
              {site.latitude.toFixed(4)}, {site.longitude.toFixed(4)}
            </div>

            {/* bandwidth floating chips — top-right, green = download, red = upload */}
            {(displayDown != null || displayUp != null) && (
              <div className="absolute top-3 right-3 flex flex-col items-end gap-1.5">
                {displayDown != null && (
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-content1/70 backdrop-blur-md border border-success/40 text-[10px] font-mono text-success ring-inner-soft">
                    <ArrowDown size={10} strokeWidth={2.5} />
                    {formatBandwidth(displayDown)}
                  </div>
                )}
                {displayUp != null && (
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-content1/70 backdrop-blur-md border border-danger/40 text-[10px] font-mono text-danger ring-inner-soft">
                    <ArrowUp size={10} strokeWidth={2.5} />
                    {formatBandwidth(displayUp)}
                  </div>
                )}
                {measured && (
                  <div
                    className="text-[10px] font-mono text-default-500 px-1"
                    title={new Date(measured.measured_at).toLocaleString()}
                  >
                    measured{" "}
                    {formatDistanceToNow(new Date(measured.measured_at), {
                      addSuffix: true,
                    })}
                  </div>
                )}
              </div>
            )}

            {/* public-address floating chip — bottom-right.
                Shows the subscribed CIDR when set; otherwise the
                agent-reported egress IP with a small "egress" suffix
                so the source is unambiguous. */}
            {publicAddress && (
              <div className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-content1/70 backdrop-blur-md border border-foreground/[0.08] text-[10px] font-mono text-foreground ring-inner-soft">
                <Globe size={10} className="text-primary-400" />
                {publicAddress.value}
                {publicAddress.source === "agent" && (
                  <span className="text-[9px] uppercase tracking-[0.18em] text-default-500 font-medium">
                    egress
                  </span>
                )}
              </div>
            )}

            {/* site-to-site VPN floating cards — bottom-left, stack
                growing upward. Each card always shows "this side first"
                regardless of how the record is stored (site_a vs site_b),
                so the user reads it from the perspective of THIS site. */}
            {visibleVpns.length > 0 && (
              <div className="absolute bottom-3 left-3 flex flex-col items-start gap-1.5 max-w-[60%]">
                {visibleVpns.map((vpn) => {
                  const thisIsA = vpn.site_a_id === site.id;
                  const thisIp = thisIsA ? vpn.ip_a : vpn.ip_b;
                  const peerId = thisIsA ? vpn.site_b_id : vpn.site_a_id;
                  const peerIp = thisIsA ? vpn.ip_b : vpn.ip_a;
                  const peerName = sitesById.get(peerId)?.name ?? "—";
                  return (
                    <div
                      key={vpn.id}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-content1/70 backdrop-blur-md border border-foreground/[0.08] text-[10px] font-mono text-foreground ring-inner-soft max-w-full"
                      title={`${thisIp} ↔ ${peerName} · ${peerIp}`}
                    >
                      <span className="truncate">{thisIp}</span>
                      <ArrowLeftRight
                        size={10}
                        className="text-default-400 shrink-0"
                      />
                      <span className="text-default-400 truncate">
                        {peerName}
                      </span>
                      <span className="text-default-400 shrink-0">·</span>
                      <span className="truncate">{peerIp}</span>
                    </div>
                  );
                })}
                {extraVpns > 0 && (
                  <div
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-content1/70 backdrop-blur-md border border-foreground/[0.08] text-[10px] font-mono text-default-500 ring-inner-soft"
                    title={`${extraVpns} more VPN${extraVpns === 1 ? "" : "s"}`}
                  >
                    +{extraVpns} more
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Body */}
          <Card.Content className="p-5 pt-4 gap-0 space-y-3.5">
            <div>
              <h3 className="text-base font-semibold tracking-tight line-clamp-1">
                {site.name}
              </h3>
              {site.description ? (
                <p className="text-xs text-default-500 line-clamp-2 mt-1 leading-relaxed">
                  {site.description}
                </p>
              ) : (
                <p className="text-xs text-default-400 italic mt-1">
                  No description
                </p>
              )}
            </div>

            {/* Footer: stat chips — icon + count only so they all fit on one row.
                The full UUID is intentionally NOT shown on the grid card; it
                still appears on the site's details page header. */}
            <div className="flex items-center gap-2 pt-3 border-t border-foreground/[0.05]">
              <div
                title={`${networkCount} ${networkCount === 1 ? "network" : "networks"}`}
                className="inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full bg-foreground/[0.04] border border-foreground/[0.08] text-[10px] font-mono tabular-nums text-default-500"
              >
                <NetworkIcon size={10} />
                {networkCount}
              </div>
              <div
                title={`${hostCount} ${hostCount === 1 ? "host" : "hosts"}`}
                className="inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full bg-foreground/[0.04] border border-foreground/[0.08] text-[10px] font-mono tabular-nums text-default-500"
              >
                <Server size={10} />
                {hostCount}
              </div>
              <div
                title={`${vipCount} ${vipCount === 1 ? "vip" : "vips"}`}
                className="inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full bg-foreground/[0.04] border border-foreground/[0.08] text-[10px] font-mono tabular-nums text-default-500"
              >
                <Waypoints size={10} />
                {vipCount}
              </div>
              <div
                title={`${clusterCount} ${clusterCount === 1 ? "cluster" : "clusters"}`}
                className="inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full bg-foreground/[0.04] border border-foreground/[0.08] text-[10px] font-mono tabular-nums text-default-500"
              >
                <Boxes size={10} />
                {clusterCount}
              </div>
            </div>
          </Card.Content>
        </Card>
      </Pressable>
    </div>
  );
}
