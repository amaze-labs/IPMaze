import { Card, Chip, Pressable } from "@heroui/react";
import { Boxes, Server, Waypoints } from "lucide-react";

import { Cluster } from "@/api/schemas";
import { clusterColor } from "@/lib/clusterColor";

interface ClusterCardProps {
  cluster: Cluster;
  hostCount: number;
  vipCount: number;
  onEdit: (cluster: Cluster) => void;
  index?: number;
}

export function ClusterCard({
  cluster,
  hostCount,
  vipCount,
  onEdit,
  index = 0,
}: ClusterCardProps) {
  const color = clusterColor(cluster.id);

  return (
    <div
      className="animate-slide-up"
      style={{
        animationDelay: `${Math.min(index * 50, 400)}ms`,
        animationFillMode: "backwards",
      }}
    >
      <Pressable onPress={() => onEdit(cluster)}>
        <Card
          role="button"
          tabIndex={0}
          className="p-0 gap-0 cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-primary/60 touch-pan-y group !rounded-[28px] bg-content1/60 border border-foreground/[0.06] hover:border-primary/40 transition-[border-color,box-shadow] duration-300 ease-out overflow-hidden shadow-none hover:shadow-glow-sm w-full ring-inner-soft"
        >
          <Card.Content className="gap-0 p-5 space-y-4">
            {/* Header */}
            <div className="flex items-start gap-3">
              <div className="relative shrink-0">
                <div className="absolute inset-0 rounded-xl bg-gradient-primary blur-md opacity-40" />
                <div className="relative w-10 h-10 rounded-xl bg-gradient-primary-vivid flex items-center justify-center text-white shadow-md shadow-primary/30 ring-inner-soft">
                  <Boxes size={16} strokeWidth={1.75} />
                </div>
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-base font-semibold tracking-tight font-mono line-clamp-1 leading-tight">
                  {cluster.name}
                </h3>
                {cluster.description ? (
                  <p className="text-xs text-default-500 line-clamp-2 mt-0.5 leading-tight">
                    {cluster.description}
                  </p>
                ) : (
                  <p className="text-xs text-default-400/60 italic mt-0.5 leading-tight">
                    No description
                  </p>
                )}
              </div>
              {/* The cluster's own colour swatch — same chip style used in the
                  address table, so cluster ↔ chip pairing is recognisable. */}
              <span
                className="inline-flex items-center h-5 px-2 rounded-full border text-[9px] uppercase tracking-wider font-medium shrink-0"
                style={{ borderColor: color.borderColor, color: color.color }}
              >
                cluster
              </span>
            </div>

            {/* Footer: member counts */}
            <div className="flex items-center gap-2 pt-3 border-t border-foreground/[0.05]">
              <Chip
                size="sm"
                variant="soft"
                className="rounded-full h-6 bg-foreground/[0.04] border border-foreground/[0.08]"
              >
                <Server size={10} className="ml-1 text-primary-400" />
                <Chip.Label className="text-[10px] font-mono uppercase tracking-wider px-1.5 text-default-500">
                  {hostCount} {hostCount === 1 ? "host" : "hosts"}
                </Chip.Label>
              </Chip>
              <Chip
                size="sm"
                variant="soft"
                className="rounded-full h-6 bg-foreground/[0.04] border border-foreground/[0.08]"
              >
                <Waypoints size={10} className="ml-1 text-primary-400" />
                <Chip.Label className="text-[10px] font-mono uppercase tracking-wider px-1.5 text-default-500">
                  {vipCount} {vipCount === 1 ? "VIP" : "VIPs"}
                </Chip.Label>
              </Chip>
            </div>
          </Card.Content>
        </Card>
      </Pressable>
    </div>
  );
}
