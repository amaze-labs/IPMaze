import {
  Button,
  Chip,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import { QRCodeSVG } from "qrcode.react";
import { Lock, ShieldOff } from "lucide-react";

import { Wifi } from "@/api/schemas";
import { buildWifiQrPayload } from "@/lib/utils";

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
      backdrop="blur"
      size="sm"
      placement="center"
      classNames={{
        base: "sm:!rounded-3xl !rounded-none !m-0 sm:my-0 h-dvh sm:h-auto !max-h-dvh sm:!max-h-[calc(100dvh-2rem)] bg-content1/95 border border-foreground/[0.08]",
        wrapper: "items-stretch sm:items-center !p-0 sm:p-4 [&>*]:!max-h-dvh",
        backdrop: "bg-background/70 backdrop-blur-md",
        header: "border-b border-foreground/[0.06] pt-safe-modal sm:!pt-3",
        footer: "border-t border-foreground/[0.06] pb-safe-modal sm:!pb-3",
        closeButton: "hover:bg-foreground/[0.06] top-safe-modal sm:!top-2",
      }}
    >
      <ModalContent>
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
                      variant="flat"
                      startContent={<Lock size={10} className="ml-1" />}
                      classNames={{
                        base: "h-6 bg-primary/15 border border-primary/30",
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
                        base: "h-6 bg-warning/15 border border-warning/30",
                        content:
                          "text-[10px] font-mono uppercase tracking-wider px-1.5 text-warning",
                      }}
                    >
                      open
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
              <Button variant="light" className="!rounded-2xl" onPress={close}>
                Done
              </Button>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
