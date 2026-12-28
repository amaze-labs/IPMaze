import { QRCodeSVG } from "qrcode.react";
import { Wifi as WifiIcon } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import type { OpenWifi } from "@/auth/WifiVaultContext";
import { CopyableValue } from "@/components/common/CopyableValue";
import { Button } from "@/components/ui/Button";
import { Modal, ModalBody, ModalClose, ModalFooter } from "@/components/ui/Modal";
import { buildWifiQrPayload } from "@/lib/utils";
import { BandChips, PasswordText, SecurityChip } from "./parts";
import { eyebrow } from "@/components/common/Section";

/**
 * "Show to join": the screen handed to a guest. A large QR code the phone
 * camera joins from, and the name and password big enough to type or read
 * aloud. A full-screen sheet on phones (the shared Modal), a centred card
 * from `sm` up.
 */
export function WifiJoinSheet({ wifi, onClose }: { wifi: OpenWifi | null; onClose: () => void }) {
  const { t } = useTranslation(["wifis", "common"]);
  return (
    <Modal
      isOpen={wifi !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
      aria-label={wifi ? t("join.joinSsid", { ssid: wifi.ssid }) : t("join.title")}
    >
      {(close) =>
        wifi && (
          <>
            {/* No header: the close button is level with the first line. */}
            <ModalClose className="end-[calc(var(--modal-edge)-(var(--close)-14px)/2)] top-[calc(var(--safe-top)+0.5rem)] sm:top-[26px]" />
            {/* auto-rows-max: the phone sheet has a fixed height and the QR box is
                overflow-hidden, so `auto` rows would shrink it under a long
                password and draw the password over it (#352). */}
            <ModalBody className="grid auto-rows-max gap-6 pb-5 pt-[calc(var(--safe-top)+3.5rem)] sm:grid-cols-[300px_minmax(0,1fr)] sm:gap-8 sm:pb-8 sm:!pt-8">
              <div className="mx-auto w-full max-w-[330px] self-start overflow-hidden rounded-[22px] bg-white p-4 sm:mx-0">
                {/* Locked (#351): a blurred code that holds no password. */}
                <QRCodeSVG
                  value={buildWifiQrPayload({ ssid: wifi.ssid, security: wifi.security, password: wifi.password })}
                  size={512}
                  level="M"
                  marginSize={0}
                  className={wifi.sealed ? "h-auto w-full blur-md" : "h-auto w-full"}
                  aria-label={wifi.sealed ? t("vault.unlockToSee") : t("join.qr", { ssid: wifi.ssid })}
                />
              </div>

              <div className="flex min-w-0 flex-col gap-4">
                <p className="flex items-center gap-2 pe-10 text-sm text-default-400">
                  <WifiIcon size={14} aria-hidden />
                  {wifi.description ? t("join.titleWith", { description: wifi.description }) : t("join.title")}
                </p>
                <div>
                  <p className={`mb-1 ${eyebrow}`}>{t("common:fields.network")}</p>
                  <p className="break-all font-mono text-[26px] font-medium leading-tight tracking-[0.04em] sm:text-[30px]">
                    {wifi.ssid}
                  </p>
                </div>
                <div>
                  <p className={`mb-1 ${eyebrow}`}>{t("join.password")}</p>
                  {wifi.sealed ? (
                    <p className="text-lg text-default-400">
                      <span className="font-mono tracking-[0.2em]">••••••••</span>
                      <span className="block text-sm">{t("vault.unlockToSee")}</span>
                    </p>
                  ) : wifi.password ? (
                    // The password copies itself, glyph after it (#205).
                    <CopyableValue value={wifi.password} kind="password" secret wrap glyphSize={18} className="hover:text-foreground">
                      <PasswordText
                        password={wifi.password}
                        className="min-w-0 break-all text-[26px] font-medium leading-tight tracking-[0.08em] sm:text-[30px]"
                      />
                    </CopyableValue>
                  ) : (
                    <p className="text-lg text-default-400">{t("join.noPassword")}</p>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <SecurityChip security={wifi.security} />
                  <BandChips band={wifi.band} />
                </div>
              </div>
            </ModalBody>
            <ModalFooter className="justify-between gap-4">
              {wifi.password ? (
                <p className="text-xs text-default-400">
                  <Trans
                    t={t}
                    i18nKey="join.colours"
                    components={{
                      cyan: <span className="text-cyan-700 dark:text-cyan-300" />,
                      pink: <span className="text-fuchsia-700 dark:text-fuchsia-300" />,
                    }}
                  />
                </p>
              ) : (
                <span />
              )}
              <Button variant="primary" className="max-sm:w-full" onPress={close}>
                {t("common:actions.done")}
              </Button>
            </ModalFooter>
          </>
        )
      }
    </Modal>
  );
}
