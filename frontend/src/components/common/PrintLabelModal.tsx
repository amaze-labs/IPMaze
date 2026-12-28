import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { QRCodeSVG } from "qrcode.react";
import { Printer, Ruler, Tag } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Segmented } from "@/components/common/Segmented";
import { Button } from "@/components/ui/Button";
import { ToggleSwitch } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader, ModalSection } from "@/components/ui/Modal";
import { usePersistedChoice } from "@/lib/usePersistedChoice";

/** What goes on a device's sticker (#242). A field left null is not drawn. */
export interface LabelTarget {
  name: string;
  /** `/appliances/:id` or `/hosts/:id`: the QR opens it. */
  path: string;
  address: string | null;
  site: string | null;
  /** One more line: an appliance's model / description, a host's cluster. */
  extra: string | null;
  /** What it is, in the footer: `switch`, `storage`, … */
  kind: string;
}

const SIZES = {
  "62x29": [62, 29],
  "62x100": [62, 100],
  "89x36": [89, 36],
} as const;
type Size = keyof typeof SIZES;
const SIZE_IDS = Object.keys(SIZES) as Size[];
const SIZE_HINT: Record<Size, "brother" | "dymo"> = {
  "62x29": "brother",
  "62x100": "brother",
  "89x36": "dymo",
};

/** The sticker, drawn in millimetres: `mm` is one millimetre on screen (a
 *  px scale for the preview) or `1mm` on paper. Black on white, like the
 *  paper — never themed. */
function Sticker({ t, size, show, mm }: { t: LabelTarget; size: Size; show: Record<Field, boolean>; mm: string }) {
  const [w, h] = SIZES[size];
  const tall = h > w;
  const u = (n: number) => `calc(${n} * ${mm})`;
  const qr = tall ? w - 16 : h - 6;
  const lines = [show.site && t.site, show.extra && t.extra].filter(Boolean).join(" · ");
  // The name on one line when it can be: shrink it to the text column (a
  // mono glyph is ~0.6 em wide), never below 3 mm — past that it wraps.
  const column = tall ? w - 6 : w - 6 - (show.qr ? qr + 2.5 : 0);
  const nameSize = Math.max(3, Math.min(5.2, column / (t.name.length * 0.6)));
  return (
    <div
      className="flex overflow-hidden bg-white text-black"
      style={{
        width: u(w),
        height: u(h),
        padding: u(3),
        gap: u(2.5),
        flexDirection: tall ? "column" : "row",
        alignItems: "center",
        justifyContent: tall ? "center" : "flex-start",
        textAlign: tall ? "center" : "left",
      }}
    >
      {show.qr && (
        <QRCodeSVG
          value={`${window.location.origin}${t.path}`}
          level="M"
          marginSize={0}
          style={{ width: u(qr), height: u(qr), flex: "none" }}
        />
      )}
      <div className="flex min-w-0 flex-col" style={{ gap: u(0.6) }}>
        <b className="font-mono font-bold leading-none tracking-tight" style={{ fontSize: u(nameSize), overflowWrap: "anywhere" }}>
          {t.name}
        </b>
        {show.address && t.address && (
          <span className="font-mono font-semibold leading-tight" style={{ fontSize: u(3.6) }}>
            {t.address}
          </span>
        )}
        {lines && (
          <span className="font-medium leading-snug" style={{ fontSize: u(2.3) }}>
            {lines}
          </span>
        )}
        <span className="font-mono uppercase leading-none tracking-[0.12em] opacity-60" style={{ fontSize: u(1.8), marginTop: u(0.6) }}>
          ipmaze · {t.kind}
        </span>
      </div>
    </div>
  );
}

type Field = "qr" | "address" | "site" | "extra";

/** "Print label" (#242): one sticker for a device, printed by the browser —
 *  any printer with a driver, no printer protocol here. Only the label is
 *  printed (`.print-only` in globals.css), on a page the label's size. */
export function PrintLabelModal({
  target,
  context,
  extraLabel,
  onClose,
}: {
  target: LabelTarget | null;
  /** The modal's context line: `sw-core · Site A`. */
  context: ReactNode;
  /** What the extra line is called on its switch ("Description", "Cluster"). */
  extraLabel: string;
  onClose: () => void;
}) {
  const { t } = useTranslation(["infrastructure", "common"]);
  const [size, setSize] = usePersistedChoice<Size>("ipmaze.print.labelSize", SIZE_IDS, "62x29");
  const [show, setShow] = useState<Record<Field, boolean>>({ qr: true, address: true, site: true, extra: true });
  const [w, h] = SIZES[size];

  // A switch exists only for what the target has: no blank line to toggle.
  const fields: [Field, string, boolean][] = [
    ["qr", t("printLabel.qr"), true],
    ["address", t("common:fields.address"), !!target?.address],
    ["site", t("common:fields.site"), !!target?.site],
    ["extra", extraLabel, !!target?.extra],
  ];

  return (
    <Modal isOpen={target !== null} onOpenChange={(open) => !open && onClose()} size="xl" aria-label={t("printLabel.title")}>
      {(close) =>
        target && (
          <>
            <ModalHeader icon={Printer} title={t("printLabel.title")} context={context} />
            <ModalBody className="py-4">
              {/* A grid of its own inside the body, not the body itself: the
                  body is squeezed to the sheet's height on a phone and would
                  squeeze a tall preview with it (#244); this one keeps its
                  content's height and the body scrolls. */}
              <div className="grid gap-5 sm:grid-cols-[260px_minmax(0,1fr)]">
                <div className="flex flex-col gap-3">
                  <ModalSection icon={Ruler} title={t("printLabel.size")}>
                    <Segmented
                      label={t("printLabel.size")}
                      value={size}
                      onChange={setSize}
                      options={SIZE_IDS.map((id) => ({ id, label: `${SIZES[id][0]} × ${SIZES[id][1]}` }))}
                      size="sm"
                      className="self-start"
                    />
                    <p className="-mt-2 text-xs text-default-400">
                      {t("printLabel.sizeLine", { w, h, hint: t(`printLabel.sizeHints.${SIZE_HINT[size]}`) })}
                    </p>
                  </ModalSection>
                  <ModalSection icon={Tag} title={t("printLabel.onLabel")}>
                    {fields
                      .filter(([, , has]) => has)
                      .map(([f, text]) => (
                        <ToggleSwitch key={f} size="sm" isSelected={show[f]} onValueChange={(v) => setShow((s) => ({ ...s, [f]: v }))}>
                          <span className="text-[13px] text-default-600">{text}</span>
                        </ToggleSwitch>
                      ))}
                  </ModalSection>
                  <p className="text-xs leading-relaxed text-default-400">
                    {t("printLabel.help")}
                  </p>
                </div>
                <div className="flex min-h-[260px] overflow-auto rounded-[18px] bg-default-200/60 p-6 max-sm:order-first">
                  {/* m-auto, not the box's flex centring: a label taller than the
                      box would be pushed out at the top, past where it scrolls (#244). */}
                  <div className="m-auto shadow-lg">
                    {/* 4.6 px a millimetre, less when the label would not fit a
                        phone: 89 mm across, or 100 mm down. */}
                    <Sticker t={target} size={size} show={show} mm={`min(4.6px, (100vw - 6rem) / ${w}, 55dvh / ${h})`} />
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
              <div className="print-only">
                <style>{`@page { size: ${w}mm ${h}mm; margin: 0; }`}</style>
                <Sticker t={target} size={size} show={show} mm="1mm" />
              </div>,
              document.body
            )}
          </>
        )
      }
    </Modal>
  );
}

