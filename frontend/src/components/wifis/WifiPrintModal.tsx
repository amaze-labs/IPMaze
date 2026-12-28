import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { Printer, FileText } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { getAppVersion } from "@/api/endpoints/auth";
import type { OpenWifi } from "@/auth/WifiVaultContext";
import { Button } from "@/components/ui/Button";
import { ToggleSwitch } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader, ModalSection } from "@/components/ui/Modal";
import { locale } from "@/i18n";
import { madeWith } from "@/lib/infra/draw";
import { buildWifiQrPayload } from "@/lib/utils";
import { bandNumber, parseBands, passwordRuns } from "@/lib/wifi";

const mm = (n: number) => `${n}mm`;
const PAGE_W = 210;
const PAGE_H = 297;
/** A millimetre in CSS px: the preview scales the paper to its pane. */
const PX_PER_MM = 96 / 25.4;

const eyebrow: CSSProperties = { fontSize: mm(3), fontWeight: 700, letterSpacing: "0.16em", textTransform: "uppercase" };

/** The password on paper. The screen's cyan and pink don't survive a
 *  black-and-white printer, so digits are underlined and symbols shaded:
 *  "l" vs "1", "-" vs "_" still read apart. */
function PaperPassword({ password }: { password: string }) {
  return (
    <span className="font-mono font-semibold" style={{ fontSize: mm(11), letterSpacing: "0.04em", overflowWrap: "anywhere" }}>
      {passwordRuns(password).map((r, i) =>
        r.kind === "digit" ? (
          <span key={i} style={{ textDecoration: "underline", textDecorationThickness: mm(0.8), textUnderlineOffset: mm(1.5) }}>
            {r.text}
          </span>
        ) : r.kind === "symbol" ? (
          <span key={i} style={{ background: "#ddd", borderRadius: mm(1.3), padding: `0 ${mm(0.6)}` }}>
            {r.text}
          </span>
        ) : (
          <span key={i}>{r.text}</span>
        )
      )}
    </span>
  );
}

const STEPS = ["camera", "point", "tap"] as const;

/** The A4 poster, in millimetres, black on white — never themed. A printer
 *  scales it down to A5 or less; there is one size. */
function Poster({ wifi, clear, site, printed, version }: { wifi: OpenWifi; clear: boolean; site: string | null; printed: string; version: string | null }) {
  const { t } = useTranslation(["wifis", "common"]);
  const bands = parseBands(wifi.band).map((b) => `${bandNumber(b)} GHz`);
  const marked = !!wifi.password && /[^\p{L}]/u.test(wifi.password);
  return (
    <div
      className="sheet-page flex shrink-0 flex-col overflow-hidden bg-white font-sans text-black shadow-lg"
      style={{ width: mm(PAGE_W), height: mm(PAGE_H), padding: `${mm(18)} ${mm(20)} ${mm(12)}`, lineHeight: 1.3 }}
    >
      <header className="flex shrink-0 items-center" style={{ gap: mm(4), paddingBottom: mm(5), borderBottom: "0.6mm solid #000" }}>
        {/* The app's logo, in colour: the one thing on the page that is not black. */}
        <img src="/logo.svg" alt="IPMaze" className="shrink-0" style={{ width: mm(12), height: mm(12) }} />
        <div className="min-w-0 flex-1">
          <h2 className="font-extrabold" style={{ fontSize: mm(9), lineHeight: 1, letterSpacing: "-0.02em" }}>
            Wi-Fi
          </h2>
          {wifi.description && (
            <p className="overflow-hidden text-ellipsis whitespace-nowrap" style={{ fontSize: mm(3.6), marginTop: mm(1.5) }}>
              {wifi.description}
            </p>
          )}
        </div>
      </header>

      <div className="flex shrink-0 justify-center" style={{ margin: `${mm(14)} 0 ${mm(10)}` }}>
        <div style={{ padding: mm(6), border: "0.6mm solid #000", borderRadius: mm(6) }}>
          {wifi.sealed ? (
            // Locked (#351): no code at all — a blurred one could still scan.
            <div className="flex items-center justify-center text-center" style={{ width: mm(92), height: mm(92), fontSize: mm(4.5) }}>
              {t("vault.unlockToPrint")}
            </div>
          ) : (
            <QRCodeSVG
              value={buildWifiQrPayload({ ssid: wifi.ssid, security: wifi.security, password: wifi.password })}
              level="M"
              marginSize={0}
              style={{ width: mm(92), height: mm(92), display: "block" }}
            />
          )}
        </div>
      </div>

      <ol className="flex shrink-0 justify-center" style={{ gap: mm(8.8), fontSize: mm(4) }}>
        {STEPS.map((s, i) => (
          <li key={s} className="inline-flex items-center" style={{ gap: mm(2.8) }}>
            <b className="inline-flex items-center justify-center rounded-full bg-black text-white" style={{ width: mm(6.8), height: mm(6.8), fontSize: mm(3.8) }}>
              {i + 1}
            </b>
            {t(`print.steps.${s}`)}
          </li>
        ))}
      </ol>

      <div className="flex shrink-0 flex-col" style={{ marginTop: mm(14), gap: mm(7) }}>
        <div>
          <p style={eyebrow}>{t("common:fields.network")}</p>
          <p className="font-mono font-semibold" style={{ fontSize: mm(12), lineHeight: 1.1, marginTop: mm(1.5), overflowWrap: "anywhere" }}>
            {wifi.ssid}
          </p>
        </div>
        <div>
          <p style={eyebrow}>{t("join.password")}</p>
          <div style={{ marginTop: mm(1.5), lineHeight: 1.25 }}>
            {wifi.sealed ? (
              <span className="font-semibold" style={{ fontSize: mm(6) }}>
                {t("vault.unlockToPrint")}
              </span>
            ) : !wifi.password ? (
              <span className="font-semibold" style={{ fontSize: mm(7) }}>
                {t("join.noPassword")}
              </span>
            ) : clear ? (
              <PaperPassword password={wifi.password} />
            ) : (
              <span className="font-semibold" style={{ fontSize: mm(6) }}>
                {t("print.scanForPassword")}
              </span>
            )}
          </div>
          {clear && marked && (
            <p style={{ fontSize: mm(2.8), marginTop: mm(2.5), color: "#444" }}>
              <Trans
                t={t}
                i18nKey="print.marks"
                components={{
                  u: <span style={{ textDecoration: "underline" }} />,
                  shade: <span style={{ background: "#ddd", padding: "0 0.6mm" }} />,
                }}
              />
            </p>
          )}
        </div>
      </div>

      <div className="flex-1" />
      <p className="shrink-0" style={{ fontSize: mm(3.4), marginBottom: mm(4) }}>
        {[wifi.security ?? t("print.openNetwork"), ...bands].join(" · ")}
      </p>
      <footer className="flex shrink-0 justify-between" style={{ borderTop: "0.2mm solid #000", paddingTop: mm(2.5), fontSize: mm(2.4), color: "#555", gap: mm(4) }}>
        <span>{[site, t("print.printed", { date: printed })].filter(Boolean).join(" · ")}</span>
        <span className="text-right">{madeWith(version)}</span>
      </footer>
    </div>
  );
}

/**
 * "Print" on a Wi-Fi's page (#314): an A4 poster to join it — QR code,
 * name and password — printed by the browser, the poster alone
 * (`.print-only.print-sheet` in globals.css). The IP sheet carries no
 * password (#313): this is the one page that does, and only when asked.
 */
export function WifiPrintModal({ wifi, site, onClose }: { wifi: OpenWifi | null; site: string | null; onClose: () => void }) {
  const { t } = useTranslation(["wifis", "common"]);
  const [clear, setClear] = useState(true);
  const version = useQuery({ queryKey: ["app-version"], queryFn: getAppVersion, staleTime: Infinity, gcTime: Infinity, retry: false }).data?.version ?? null;
  const printed = new Intl.DateTimeFormat(locale(), { dateStyle: "medium" }).format(new Date());

  // The paper keeps its size; the preview scales it to the pane's width,
  // and never past ~60% of the window's height, so the whole page shows.
  const [pane, setPane] = useState<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(0.5);
  const ro = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    if (!pane) return;
    const fit = () => setScale(Math.min(1, (pane.clientWidth - 48) / (PAGE_W * PX_PER_MM), (window.innerHeight * 0.6) / (PAGE_H * PX_PER_MM)));
    fit();
    ro.current = new ResizeObserver(fit);
    ro.current.observe(pane);
    window.addEventListener("resize", fit);
    return () => {
      ro.current?.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [pane]);

  return (
    <Modal isOpen={wifi !== null} onOpenChange={(open) => !open && onClose()} size="xl" aria-label={t("print.title")}>
      {(close) =>
        wifi && (
          <>
            <ModalHeader icon={Printer} title={t("print.title")} context={<span className="font-mono">{wifi.ssid}</span>} />
            <ModalBody className="py-4">
              <div className="grid gap-5 sm:grid-cols-[260px_minmax(0,1fr)]">
                <div className="flex flex-col gap-3">
                  {wifi.password && (
                    <ModalSection icon={FileText} title={t("print.onThePage")}>
                      <ToggleSwitch size="sm" isSelected={clear} onValueChange={setClear}>
                        <span className="flex flex-col">
                          <span className="text-[13px] text-default-600">{t("print.clear")}</span>
                          <span className="text-xs text-default-400">
                            {clear ? t("print.clearOn") : t("print.clearOff")}
                          </span>
                        </span>
                      </ToggleSwitch>
                    </ModalSection>
                  )}
                  {wifi.sealed && <p className="text-xs leading-relaxed text-warning">{t("vault.unlockToPrint")}</p>}
                  <p className="text-xs leading-relaxed text-default-400">
                    {t("print.hint")}
                  </p>
                </div>
                <div ref={setPane} className="flex overflow-hidden rounded-[18px] bg-default-200/60 p-6 max-sm:order-first">
                  <div className="mx-auto" style={{ width: PAGE_W * PX_PER_MM * scale, height: PAGE_H * PX_PER_MM * scale }}>
                    <div className="origin-top-left" style={{ transform: `scale(${scale})`, width: PAGE_W * PX_PER_MM }}>
                      <Poster wifi={wifi} clear={clear} site={site} printed={printed} version={version} />
                    </div>
                  </div>
                </div>
              </div>
            </ModalBody>
            <ModalFooter>
              <Button variant="outline" onPress={close}>
                {t("common:actions.cancel")}
              </Button>
              <Button variant="primary" startContent={<Printer size={14} />} onPress={() => window.print()}>
                {t("common:actions.print")}
              </Button>
            </ModalFooter>
            {createPortal(
              <div className="print-only print-sheet">
                <style>{"@page { size: A4; margin: 0; }"}</style>
                <Poster wifi={wifi} clear={clear} site={site} printed={printed} version={version} />
              </div>,
              document.body
            )}
          </>
        )
      }
    </Modal>
  );
}
