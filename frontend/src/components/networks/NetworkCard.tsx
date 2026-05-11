import { Card, CardBody, Chip } from "@heroui/react";
import {
  Cable,
  ListTree,
  MapPin,
  Network as NetworkIcon,
  Server,
  Wifi as WifiIcon,
} from "lucide-react";

import { Network, Site, Wifi } from "@/api/schemas";

interface NetworkCardProps {
  network: Network;
  site?: Site;
  wifi?: Wifi;
  interfaceCount: number;
  hostCount: number;
  onEdit: (network: Network) => void;
  onViewIps: (network: Network) => void;
  index?: number;
}

interface InfoRowProps {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}

function InfoRow({ label, value, mono = true }: InfoRowProps) {
  return (
    <div className="flex items-baseline gap-3 text-xs">
      <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium w-16 shrink-0">
        {label}
      </span>
      <span
        className={`text-foreground/90 truncate ${mono ? "font-mono" : ""}`}
      >
        {value}
      </span>
    </div>
  );
}

/** Subtle "not set" placeholder used in every InfoRow whose backing field is
 *  empty — keeps all cards the same height regardless of how complete the
 *  underlying network record is. */
const NA = () => (
  <span className="text-default-400/50 italic font-sans">N/A</span>
);

export function NetworkCard({
  network,
  site,
  wifi,
  interfaceCount,
  hostCount,
  onEdit,
  onViewIps,
  index = 0,
}: NetworkCardProps) {
  const hasDhcp = network.dhcp_start && network.dhcp_end;
  const dnsList = network.dhcp_dns ?? [];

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
        onPress={() => onEdit(network)}
        className="group !rounded-[28px] bg-content1/60 border border-foreground/[0.06] hover:border-primary/40 transition-[border-color,box-shadow] duration-300 ease-out overflow-hidden shadow-none hover:shadow-glow-sm w-full ring-inner-soft"
      >
        <CardBody className="p-5 space-y-4">
          {/* Header: icon + subnet + VLAN chip */}
          <div className="flex items-start gap-3">
            <div className="relative shrink-0">
              <div className="absolute inset-0 rounded-xl bg-gradient-primary blur-md opacity-40" />
              <div className="relative w-10 h-10 rounded-xl bg-gradient-primary-vivid flex items-center justify-center text-white shadow-md shadow-primary/30 ring-inner-soft">
                <NetworkIcon size={16} strokeWidth={1.75} />
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-lg font-semibold tracking-tight font-mono leading-tight truncate">
                {network.subnet}
              </h3>
              {network.description ? (
                <p className="text-xs text-default-500 line-clamp-1 mt-0.5 leading-tight">
                  {network.description}
                </p>
              ) : (
                <p className="text-xs text-default-400/60 italic mt-0.5 leading-tight">
                  No description
                </p>
              )}
            </div>
            {network.vlan != null && (
              <Chip
                size="sm"
                variant="flat"
                classNames={{
                  base: "h-6 bg-primary/15 border border-primary/30 shrink-0",
                  content:
                    "text-[10px] font-mono uppercase tracking-wider px-1.5 text-primary-300",
                }}
              >
                VLAN {network.vlan}
              </Chip>
            )}
          </div>

          {/* Info rows — always render all 5 so every card has the same
              height regardless of how many fields are populated. */}
          <div className="space-y-1.5 pt-1">
            <InfoRow
              label="Site"
              mono={false}
              value={
                site ? (
                  <span className="inline-flex items-center gap-1.5">
                    <MapPin size={11} className="text-default-400" />
                    {site.name}
                  </span>
                ) : (
                  <NA />
                )
              }
            />
            <InfoRow
              label="Wi-Fi"
              mono={false}
              value={
                wifi ? (
                  <span className="inline-flex items-center gap-1.5">
                    <WifiIcon size={11} className="text-default-400" />
                    {wifi.ssid}
                  </span>
                ) : (
                  <NA />
                )
              }
            />
            <InfoRow
              label="Gateway"
              value={network.gateway ? network.gateway : <NA />}
            />
            <InfoRow
              label="DHCP"
              value={
                hasDhcp ? (
                  <span>
                    {network.dhcp_start}
                    <span className="text-default-500 mx-1">→</span>
                    {network.dhcp_end}
                  </span>
                ) : (
                  <NA />
                )
              }
            />
            <InfoRow
              label="DNS"
              value={dnsList.length > 0 ? dnsList.join(", ") : <NA />}
            />
          </div>

          {/* Footer: counts + view IPs button */}
          <div className="flex items-center justify-between gap-2 pt-3 border-t border-foreground/[0.05]">
            <div className="flex items-center gap-1.5">
              <Chip
                size="sm"
                variant="flat"
                startContent={<Cable size={10} className="ml-1" />}
                classNames={{
                  base: "h-6 bg-foreground/[0.04] border border-foreground/[0.08]",
                  content:
                    "text-[10px] font-mono uppercase tracking-wider px-1.5 text-default-500",
                }}
              >
                {interfaceCount}{" "}
                {interfaceCount === 1 ? "interface" : "interfaces"}
              </Chip>
              <Chip
                size="sm"
                variant="flat"
                startContent={<Server size={10} className="ml-1" />}
                classNames={{
                  base: "h-6 bg-foreground/[0.04] border border-foreground/[0.08]",
                  content:
                    "text-[10px] font-mono uppercase tracking-wider px-1.5 text-default-500",
                }}
              >
                {hostCount} {hostCount === 1 ? "host" : "hosts"}
              </Chip>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onViewIps(network);
              }}
              className="inline-flex items-center gap-1.5 h-7 px-3 rounded-full bg-primary/15 border border-primary/30 text-[10px] uppercase tracking-wider text-primary-300 font-medium hover:bg-primary/25 transition-colors"
              aria-label={`View IP map for ${network.subnet}`}
            >
              <ListTree size={11} />
              IP map
            </button>
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
