import type { ReactNode } from "react";
import { Download, KeyRound } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { CopyableBlock } from "@/components/common/CopyableValue";
import { Button } from "@/components/ui/Button";
import { Modal, ModalBody, ModalHeader } from "@/components/ui/Modal";

interface RecoveryCodesProps {
  codes: string[];
  /** Called when the user confirms they've saved the codes. */
  onDone: () => void;
  doneLabel?: string;
}

/** The one-time reveal of recovery codes: mono grid that copies itself + download +
 *  an explicit "I've saved them" confirmation. */
export function RecoveryCodes({
  codes,
  onDone,
  doneLabel,
}: RecoveryCodesProps) {
  const { t } = useTranslation("settings");
  const text = codes.join("\n");

  const onDownload = () => {
    const blob = new Blob(
      [
        `${t("recoveryCodes.fileTitle")}\n`,
        `${t("recoveryCodes.fileHint")}\n\n`,
        text,
        "\n",
      ],
      { type: "text/plain" },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ipmaze-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg bg-warning/10 border border-warning/25 px-3 py-2 text-xs text-warning leading-relaxed">
        <Trans t={t} i18nKey="recoveryCodes.warning" components={{ b: <strong /> }} />
      </div>
      {/* The grid copies itself, glyph in its corner (#205). Spans, not an
          <ol>: a list can't sit inside a <button>. */}
      <CopyableBlock
        value={text}
        kind={t("recoveryCodes.copyKind")}
        className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06] px-5 py-4 font-mono text-sm tracking-wider hover:bg-foreground/[0.05]"
      >
        {codes.map((c) => (
          <span key={c} className="text-foreground/90">
            {c}
          </span>
        ))}
      </CopyableBlock>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="tertiary"
          size="sm"
          className="font-medium"
          startContent={<Download size={14} />}
          onPress={onDownload}
        >
          {t("recoveryCodes.download")}
        </Button>
        <Button
          type="button"
          variant="primary"
          size="sm"
          className="font-medium ml-auto"
          onPress={onDone}
        >
          {doneLabel ?? t("recoveryCodes.saved")}
        </Button>
      </div>
    </div>
  );
}

/** The same reveal in a dialog of its own, open while there are `codes`. They
 *  are shown once: no click-away, no Esc. */
export function RecoveryCodesModal({
  codes,
  title,
  context,
  onDone,
}: {
  codes: string[] | null;
  title: string;
  context?: ReactNode;
  onDone: () => void;
}) {
  return (
    <Modal
      isOpen={codes !== null}
      onOpenChange={(open) => {
        if (!open) onDone();
      }}
      size="sm"
      fit
      isDismissable={false}
      isKeyboardDismissDisabled
      hideCloseButton
    >
      <ModalHeader icon={KeyRound} title={title} context={context} />
      <ModalBody className="py-5">{codes && <RecoveryCodes codes={codes} onDone={onDone} />}</ModalBody>
    </Modal>
  );
}
