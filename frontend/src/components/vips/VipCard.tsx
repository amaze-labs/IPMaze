import { Card, CardBody, Chip } from "@heroui/react";
import { Network as NetworkIcon, Waypoints } from "lucide-react";

import { Network, Vip } from "@/api/schemas";

interface VipCardProps {
  vip: Vip;
  network?: Network;
  onEdit: (vip: Vip) => void;
  index?: number;
}

export function VipCard({ vip, network, onEdit, index = 0 }: VipCardProps) {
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
        onPress={() => onEdit(vip)}
        className="group !rounded-[28px] bg-content1/60 border border-foreground/[0.06] hover:border-primary/40 transition-[border-color,box-shadow] duration-300 ease-out overflow-hidden shadow-none hover:shadow-glow-sm w-full ring-inner-soft"
      >
        <CardBody className="p-5 space-y-4">
          {/* Header: icon + hostname + IP chip */}
          <div className="flex items-start gap-3">
            <div className="relative shrink-0">
              <div className="absolute inset-0 rounded-xl bg-gradient-primary blur-md opacity-40" />
              <div className="relative w-10 h-10 rounded-xl bg-gradient-primary-vivid flex items-center justify-center text-white shadow-md shadow-primary/30 ring-inner-soft">
                <Waypoints size={16} strokeWidth={1.75} />
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-semibold tracking-tight font-mono line-clamp-1 leading-tight">
                {vip.hostname}
              </h3>
              {vip.description ? (
                <p className="text-xs text-default-500 line-clamp-2 mt-0.5 leading-tight">
                  {vip.description}
                </p>
              ) : (
                <p className="text-xs text-default-400/60 italic mt-0.5 leading-tight">
                  No description
                </p>
              )}
            </div>
            <Chip
              size="sm"
              variant="flat"
              classNames={{
                base: "h-6 bg-pink-500/15 border border-pink-500/30 shrink-0",
                content:
                  "text-[10px] font-mono uppercase tracking-wider px-1.5 text-pink-400",
              }}
            >
              VIP
            </Chip>
          </div>

          {/* IP + Network + MAC */}
          <div className="space-y-1.5 pt-1">
            <div className="flex items-baseline gap-3 text-xs">
              <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium w-16 shrink-0">
                IP
              </span>
              <span className="font-mono text-foreground tabular-nums">
                {vip.ip}
              </span>
            </div>
            <div className="flex items-baseline gap-3 text-xs">
              <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium w-16 shrink-0">
                Network
              </span>
              <span className="inline-flex items-center gap-1.5 text-foreground/90 min-w-0">
                <NetworkIcon size={11} className="text-primary-400 shrink-0" />
                <span className="font-mono truncate">
                  {network?.subnet ?? "Unknown network"}
                </span>
                {network?.vlan != null && (
                  <span className="font-mono text-default-500 shrink-0">
                    · VLAN {network.vlan}
                  </span>
                )}
              </span>
            </div>
            <div className="flex items-baseline gap-3 text-xs">
              <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium w-16 shrink-0">
                MAC
              </span>
              {vip.mac ? (
                <span className="font-mono text-foreground/90 uppercase tracking-wider">
                  {vip.mac}
                </span>
              ) : (
                <span className="text-default-400/50 italic font-sans">
                  N/A
                </span>
              )}
            </div>
          </div>

        </CardBody>
      </Card>
    </div>
  );
}
