import { Chip } from "@heroui/react";
import { QRCodeSVG } from "qrcode.react";
import { Lock, ShieldOff } from "lucide-react";

import { Wifi } from "@/api/schemas";
import { buildWifiQrPayload } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";

interface WifiQrModalProps {
  isOpen: boolean;
  onClose: () => void;
  wifi: Wifi | null;
}

export function WifiQrModal({ isOpen, onClose, wifi }: WifiQrModalProps) {
  // Build the payload eagerly with placeholder data when wifi is null so the
  // hook order is stable; HeroUI Modal won't actually render the body when
  // isOpen=false, so this is purely defensive.
  const payload = wifi
    ? buildWifiQrPayload({
        ssid: wifi.ssid,
        security: wifi.security,
        password: wifi.password,
      })
    : "";

  const hasSecurity = !!wifi?.security;

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="sm"
      className="sm:!rounded-3xl sm:!max-h-[calc(100dvh-2rem)]"
    >
      {(close) => (
        <>
          <ModalHeader className="flex flex-col gap-1 pb-4">
            <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
              Share Wi-Fi
            </span>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xl font-semibold tracking-tight leading-tight">
                {wifi?.ssid ?? "—"}
              </span>
              {wifi && (
                hasSecurity ? (
                  <Chip
                    size="sm"
                    variant="soft"
                    className="h-6 rounded-full bg-primary/15 border border-primary/30"
                  >
                    <Lock size={10} className="ml-1" />
                    <Chip.Label className="text-[10px] font-mono uppercase tracking-wider px-1.5 text-primary-300">
                      {wifi.security}
                    </Chip.Label>
                  </Chip>
                ) : (
                  <Chip
                    size="sm"
                    variant="soft"
                    className="h-6 rounded-full bg-warning/15 border border-warning/30"
                  >
                    <ShieldOff size={10} className="ml-1" />
                    <Chip.Label className="text-[10px] font-mono uppercase tracking-wider px-1.5 text-warning">
                      open
                    </Chip.Label>
                  </Chip>
                )
              )}
            </div>
          </ModalHeader>

          <ModalBody className="py-6">
            {wifi ? (
              <div className="flex flex-col items-center gap-4">
                {/* White background is mandatory: most QR scanners assume
                    dark modules on light ground. A dark background works
                    with `fgColor: white` but cameras struggle to read it.*/}
                <div className="bg-white p-5 rounded-2xl shadow-glow-sm ring-inner-soft">
                  <QRCodeSVG
                    value={payload}
                    size={240}
                    level="M"
                    marginSize={0}
                    aria-label={`Wi-Fi QR code for ${wifi.ssid}`}
                  />
                </div>
                <p className="text-center text-xs text-default-500 leading-relaxed max-w-xs">
                  Point your phone camera at the code to join{" "}
                  <span className="font-mono text-foreground/80">
                    {wifi.ssid}
                  </span>
                  .
                </p>
              </div>
            ) : (
              <p className="text-sm text-default-500 text-center py-4">
                No Wi-Fi selected.
              </p>
            )}
          </ModalBody>

          <ModalFooter className="pt-4">
            <Button variant="ghost" className="!rounded-2xl" onPress={close}>
              Done
            </Button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
