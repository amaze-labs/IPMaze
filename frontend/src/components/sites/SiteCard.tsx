import { Card, CardBody } from "@heroui/react";
import {
  ArrowDown,
  ArrowUp,
  Boxes,
  Globe,
  MapPin,
  Network as NetworkIcon,
  Server,
  Waypoints,
} from "lucide-react";

import { Site } from "@/api/schemas";
import { MiniMap } from "@/components/map/MiniMap";
import { UuidChip } from "@/components/common/UuidChip";
import { formatBandwidth } from "@/lib/utils";

interface SiteCardProps {
  site: Site;
  networkCount: number;
  hostCount: number;
  vipCount: number;
  clusterCount: number;
  onEdit: (site: Site) => void;
  index?: number;
}

export function SiteCard({
  site,
  networkCount,
  hostCount,
  vipCount,
  clusterCount,
  onEdit,
  index = 0,
}: SiteCardProps) {
  return (
    <div
      className="animate-slide-up"
      style={{
        animationDelay: `${Math.min(index * 50, 400)}ms`,
        animationFillMode: "backwards",
      }}
    >
      <Card
        isPressable
        disableRipple
        onPress={() => onEdit(site)}
        className="group !rounded-[28px] bg-content1/60 border border-foreground/[0.06] hover:border-primary/40 transition-[border-color,box-shadow] duration-300 ease-out overflow-hidden shadow-none hover:shadow-glow-sm w-full ring-inner-soft"
      >
        {/* Map */}
        <div className="aspect-[16/9] w-full overflow-hidden relative bg-content2">
          <MiniMap latitude={site.latitude} longitude={site.longitude} />

          {/* coords floating chip — top-left, content1/foreground tokens so it
              flips automatically between dark and light mode */}
          <div className="absolute top-3 left-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-content1/70 backdrop-blur-md border border-foreground/[0.08] text-[10px] font-mono text-foreground ring-inner-soft">
            <MapPin size={10} className="text-primary-400" />
            {site.latitude.toFixed(4)}, {site.longitude.toFixed(4)}
          </div>

          {/* bandwidth floating chips — top-right, green = download, red = upload */}
          {(site.download_mbps != null || site.upload_mbps != null) && (
            <div className="absolute top-3 right-3 flex flex-col items-end gap-1.5">
              {site.download_mbps != null && (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-content1/70 backdrop-blur-md border border-success/40 text-[10px] font-mono text-success ring-inner-soft">
                  <ArrowDown size={10} strokeWidth={2.5} />
                  {formatBandwidth(site.download_mbps)}
                </div>
              )}
              {site.upload_mbps != null && (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-content1/70 backdrop-blur-md border border-danger/40 text-[10px] font-mono text-danger ring-inner-soft">
                  <ArrowUp size={10} strokeWidth={2.5} />
                  {formatBandwidth(site.upload_mbps)}
                </div>
              )}
            </div>
          )}

          {/* public-subnet floating chip — bottom-right */}
          {site.public_subnet && (
            <div className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-content1/70 backdrop-blur-md border border-foreground/[0.08] text-[10px] font-mono text-foreground ring-inner-soft">
              <Globe size={10} className="text-primary-400" />
              {site.public_subnet}
            </div>
          )}
        </div>

        {/* Body */}
        <CardBody className="p-5 pt-4 space-y-3.5">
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

          {/* UUID full */}
          <div className="pt-0.5">
            <UuidChip value={site.id} truncate={false} />
          </div>

          {/* Footer: stat chips — icon + count only so they all fit on one row */}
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
        </CardBody>
      </Card>
    </div>
  );
}
