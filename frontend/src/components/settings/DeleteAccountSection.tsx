import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { DeleteAccountDialog } from "@/components/settings/DeleteAccountDialog";
import { Button } from "@/components/ui/Button";
import { Modal, ModalSection } from "@/components/ui/Modal";

/** Settings → Profile: delete your own account (#681). */
export function DeleteAccountSection() {
  const { t } = useTranslation("settings");
  const [isOpen, setIsOpen] = useState(false);
  // Closed in the middle of a request, it would go on unseen.
  const [isBusy, setIsBusy] = useState(false);

  return (
    <ModalSection title={t("deleteAccount.title")}>
      <p className="text-xs text-default-500 leading-relaxed">{t("deleteAccount.hint")}</p>
      <Button
        type="button"
        variant="danger-soft"
        size="sm"
        startContent={<Trash2 size={14} />}
        className="self-start font-medium"
        onPress={() => setIsOpen(true)}
      >
        {t("deleteAccount.open")}
      </Button>
      <Modal
        isOpen={isOpen}
        onOpenChange={setIsOpen}
        size="lg"
        isDismissable={!isBusy}
        isKeyboardDismissDisabled={isBusy}
        hideCloseButton={isBusy}
      >
        {(close) => <DeleteAccountDialog onClose={close} onBusyChange={setIsBusy} />}
      </Modal>
    </ModalSection>
  );
}
