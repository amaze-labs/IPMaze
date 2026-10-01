import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Camera, Check, Copy, Wifi as WifiIcon } from "lucide-react";

import type { Wifi } from "@/api/schemas";
import { Button } from "@/components/ui/Button";
import { Modal, ModalBody, ModalFooter } from "@/components/ui/Modal";
import { buildWifiQrPayload, copyToClipboard } from "@/lib/utils";
import { BandChips, PasswordText, SecurityChip } from "./parts";

/**
 * "Show to join": the screen handed to a guest. A large QR code the phone
 * camera joins from, and the name and password big enough to type or read
 * aloud. A full-screen sheet on phones (the shared Modal), a centred card
 * from `sm` up.
 */
export function WifiJoinSheet({ wifi, onClose }: { wifi: Wifi | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (wifi?.password && (await copyToClipboard(wifi.password))) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <Modal
      isOpen={wifi !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="3xl"
      aria-label={wifi ? `Join ${wifi.ssid}` : "Join Wi-Fi"}
      className="sm:!rounded-3xl"
    >
      {(close) =>
        wifi && (
          <>
            <ModalBody className="grid gap-6 px-5 pb-5 pt-[calc(var(--safe-top)+3.5rem)] sm:grid-cols-[300px_minmax(0,1fr)] sm:gap-8 sm:p-8 sm:!pt-8">
              <div className="mx-auto w-full max-w-[330px] self-start rounded-[22px] bg-white p-4 sm:mx-0">
                <QRCodeSVG
                  value={buildWifiQrPayload({ ssid: wifi.ssid, security: wifi.security, password: wifi.password })}
                  size={512}
                  level="M"
                  marginSize={0}
                  className="h-auto w-full"
                  aria-label={`QR code to join ${wifi.ssid}`}
                />
              </div>

              <div className="flex min-w-0 flex-col gap-4">
                <p className="flex items-center gap-2 pe-10 text-sm text-default-400">
                  <WifiIcon size={14} aria-hidden />
                  Join Wi-Fi{wifi.description ? ` · ${wifi.description}` : ""}
                </p>
                <div>
                  <p className="mb-1 text-[10px] font-medium uppercase tracking-[0.18em] text-default-400">Network</p>
                  <p className="break-all font-mono text-[26px] font-medium leading-tight tracking-[0.04em] sm:text-[30px]">
                    {wifi.ssid}
                  </p>
                </div>
                <div>
                  <p className="mb-1 text-[10px] font-medium uppercase tracking-[0.18em] text-default-400">Password</p>
                  {wifi.password ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <PasswordText
                        password={wifi.password}
                        className="min-w-0 break-all text-[26px] font-medium leading-tight tracking-[0.08em] sm:text-[30px]"
                      />
                      <Button variant="outline" size="sm" className="ml-auto" startContent={copied ? <Check size={14} /> : <Copy size={14} />} onPress={copy}>
                        {copied ? "Copied" : "Copy"}
                      </Button>
                    </div>
                  ) : (
                    <p className="text-lg text-default-400">None — it is an open network</p>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <SecurityChip security={wifi.security} />
                  <BandChips band={wifi.band} />
                </div>
                <div className="flex gap-3 rounded-2xl border border-foreground/[0.08] bg-content2/60 p-3.5 text-sm">
                  <Camera size={18} className="mt-0.5 shrink-0 text-default-400" aria-hidden />
                  <p className="text-default-500">
                    <span className="block font-medium text-foreground">iPhone or Android</span>
                    Open the Camera, point it at the code, tap the Wi-Fi banner. No camera? Type the name and password above.
                  </p>
                </div>
              </div>
            </ModalBody>
            <ModalFooter className="justify-between gap-4">
              {wifi.password ? (
                <p className="text-xs text-default-400">
                  Digits in <span className="text-cyan-300">cyan</span>, symbols in{" "}
                  <span className="text-fuchsia-300">pink</span>, so it reads aloud without mistakes.
                </p>
              ) : (
                <span />
              )}
              <Button variant="primary" className="max-sm:w-full" onPress={close}>
                Done
              </Button>
            </ModalFooter>
          </>
        )
      }
    </Modal>
  );
}
