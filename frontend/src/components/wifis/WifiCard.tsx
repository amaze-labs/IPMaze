import { useState } from "react";
import { Card, CardBody, Chip, Tooltip } from "@heroui/react";
import {
  Wifi as WifiIcon,
  Lock,
  MapPin,
  Router,
  ShieldOff,
  Copy,
  Check,
  KeyRound,
  Network as NetworkIcon,
  QrCode,
} from "lucide-react";

import { Wifi } from "@/api/schemas";
import { copyToClipboard } from "@/lib/utils";
import { WifiQrModal } from "./WifiQrModal";

/**
 * A site this SSID reaches, and how. A Wifi row has no site of its own:
 * it gets one through the networks mapped to it (`Network.wifi_id`) and
 * through the APs broadcasting it (`NetworkAppliance.wifi_ids`), which
 * is why both flags are carried — the card shows WHY a site is listed,
 * otherwise the site filter's result is unexplainable.
 */
export interface WifiSiteRef {
  id: string;
  name: string;
  viaNetwork: boolean;
  viaAp: boolean;
}

interface WifiCardProps {
  wifi: Wifi;
  networkCount: number;
  sites: WifiSiteRef[];
  onEdit: (wifi: Wifi) => void;
  index?: number;
}

function parseBands(band: string | null | undefined): string[] {
  if (!band) return [];
  return band
    .split(",")
    .map((b) => b.trim())
    .filter((b) => b.length > 0);
}

export function WifiCard({
  wifi,
  networkCount,
  sites,
  onEdit,
  index = 0,
}: WifiCardProps) {
  const bands = parseBands(wifi.band);
  const hasSecurity = !!wifi.security;
  const hasPassword = !!wifi.password;
  const [copied, setCopied] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);

  const onCopyPassword = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (!wifi.password) return;
    const ok = await copyToClipboard(wifi.password);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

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
        onPress={() => onEdit(wifi)}
        className="touch-pan-y group !rounded-[28px] bg-content1/60 border border-foreground/[0.06] hover:border-primary/40 transition-[border-color,box-shadow] duration-300 ease-out overflow-hidden shadow-none hover:shadow-glow-sm w-full ring-inner-soft"
      >
        <CardBody className="p-5 space-y-4">
          {/* Header: icon + ssid + security */}
          <div className="flex items-start gap-3">
            <div className="relative shrink-0">
              <div className="absolute inset-0 rounded-xl bg-gradient-primary blur-md opacity-40" />
              <div className="relative w-10 h-10 rounded-xl bg-gradient-primary-vivid flex items-center justify-center text-white shadow-md shadow-primary/30 ring-inner-soft">
                <WifiIcon size={16} strokeWidth={1.75} />
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-semibold tracking-tight line-clamp-1 leading-tight">
                {wifi.ssid}
              </h3>
              {wifi.description ? (
                <p className="text-xs text-default-500 line-clamp-1 mt-0.5 leading-tight">
                  {wifi.description}
                </p>
              ) : (
                <p className="text-xs text-default-400/60 italic mt-0.5 leading-tight">
                  No description
                </p>
              )}
            </div>
            {hasSecurity ? (
              <Chip
                size="sm"
                variant="flat"
                startContent={<Lock size={10} className="ml-1" />}
                classNames={{
                  base: "h-6 bg-primary/15 border border-primary/30 shrink-0",
                  content:
                    "text-[10px] font-mono uppercase tracking-wider px-1.5 text-primary-300",
                }}
              >
                {wifi.security}
              </Chip>
            ) : (
              <Chip
                size="sm"
                variant="flat"
                startContent={<ShieldOff size={10} className="ml-1" />}
                classNames={{
                  base: "h-6 bg-warning/15 border border-warning/30 shrink-0",
                  content:
                    "text-[10px] font-mono uppercase tracking-wider px-1.5 text-warning",
                }}
              >
                open
              </Chip>
            )}
          </div>

          {/* Bands — always render the row so every card has the same
              height; show a soft N/A placeholder when no band is set. */}
          <div className="flex flex-wrap gap-1.5 min-h-6">
            {bands.length > 0 ? (
              bands.map((b) => (
                <Chip
                  key={b}
                  size="sm"
                  variant="flat"
                  classNames={{
                    base: "h-6 bg-secondary/15 border border-secondary/30",
                    content:
                      "text-[10px] font-mono uppercase tracking-wider px-1.5 text-secondary font-medium",
                  }}
                >
                  {b}
                </Chip>
              ))
            ) : (
              <span className="text-[10px] uppercase tracking-[0.18em] text-default-400/50 italic font-sans self-center">
                No band set
              </span>
            )}
          </div>

          {/* Sites — derived, never stored on the Wifi row. The glyph says
              where the link comes from: a network mapped to this SSID, an
              AP broadcasting it, or both. Same fixed-height treatment as
              the bands row so cards stay aligned. */}
          <div className="flex flex-wrap gap-1.5 min-h-6">
            {sites.length > 0 ? (
              sites.map((site) => {
                const Glyph =
                  site.viaNetwork && site.viaAp
                    ? MapPin
                    : site.viaAp
                      ? Router
                      : NetworkIcon;
                const how =
                  site.viaNetwork && site.viaAp
                    ? "Mapped to a network here, and broadcast by an AP here"
                    : site.viaAp
                      ? "Broadcast by an AP at this site"
                      : "Mapped to a network at this site";
                return (
                  <Tooltip
                    key={site.id}
                    content={how}
                    delay={400}
                    radius="md"
                    classNames={{
                      content:
                        "bg-content1/95 border border-foreground/[0.08]",
                    }}
                  >
                    <Chip
                      size="sm"
                      variant="flat"
                      startContent={
                        <Glyph size={10} className="ml-1 text-default-400" />
                      }
                      classNames={{
                        base: "h-6 bg-foreground/[0.04] border border-foreground/[0.08] max-w-[160px]",
                        content:
                          "text-[10px] tracking-wider px-1.5 text-default-500 truncate",
                      }}
                    >
                      {site.name}
                    </Chip>
                  </Tooltip>
                );
              })
            ) : (
              <span className="text-[10px] uppercase tracking-[0.18em] text-default-400/50 italic font-sans self-center">
                No site
              </span>
            )}
          </div>

          {/* Footer: networks count + quick actions (QR + copy password) */}
          <div className="flex items-center justify-between gap-2 pt-3 border-t border-foreground/[0.05]">
            <Chip
              size="sm"
              variant="flat"
              startContent={<NetworkIcon size={10} className="ml-1 text-primary-400" />}
              classNames={{
                base: "h-6 bg-foreground/[0.04] border border-foreground/[0.08]",
                content:
                  "text-[10px] font-mono uppercase tracking-wider px-1.5 text-default-500",
              }}
            >
              {networkCount} {networkCount === 1 ? "network" : "networks"}
            </Chip>

            <div className="flex items-center gap-1.5">
              <Tooltip
                content="Show join QR code"
                delay={400}
                radius="md"
                classNames={{
                  content: "bg-content1/95 border border-foreground/[0.08]",
                }}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    setQrOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full bg-foreground/[0.04] border border-foreground/[0.08] hover:bg-foreground/[0.07] hover:border-primary/40 transition-colors text-[10px] uppercase tracking-wider font-medium text-default-400 hover:text-foreground"
                  aria-label={`Show QR code for ${wifi.ssid}`}
                >
                  <QrCode size={11} />
                  <span>QR</span>
                </button>
              </Tooltip>

              {hasPassword && (
                <Tooltip
                  content={copied ? "Password copied" : "Copy password"}
                  delay={400}
                  radius="md"
                  classNames={{
                    content:
                      "bg-content1/95 border border-foreground/[0.08]",
                  }}
                >
                  <button
                    type="button"
                    onClick={onCopyPassword}
                    className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full bg-foreground/[0.04] border border-foreground/[0.08] hover:bg-foreground/[0.07] hover:border-primary/40 transition-colors text-[10px] uppercase tracking-wider font-medium text-default-400 hover:text-foreground"
                    aria-label="Copy password"
                  >
                    <KeyRound size={11} />
                    {copied ? (
                      <>
                        <Check size={11} className="text-success" />
                        <span className="text-success">copied</span>
                      </>
                    ) : (
                      <>
                        <Copy size={11} />
                        <span>password</span>
                      </>
                    )}
                  </button>
                </Tooltip>
              )}
            </div>
          </div>
        </CardBody>
      </Card>

      <WifiQrModal
        isOpen={qrOpen}
        onClose={() => setQrOpen(false)}
        wifi={wifi}
      />
    </div>
  );
}
