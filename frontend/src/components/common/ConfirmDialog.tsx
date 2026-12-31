import { ReactNode } from "react";
import { Modal as HeroModal } from "@heroui/react";
import { AlertTriangle, Info } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/Button";
import { Modal, ModalBody, ModalError } from "@/components/ui/Modal";

type Variant = "danger" | "warning" | "primary";

interface ConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  /** An entity's name in it goes in `font-mono`, without quotes:
   *  `<>Delete <span className="font-mono">sw-core</span>?</>`. A prose
   *  name (a site, a tenant) stays sans. */
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: Variant;
  icon?: ReactNode;
  isLoading?: boolean;
  /** Still finding out what the action takes with it: it can't be confirmed
   *  yet, but it can be left. */
  isChecking?: boolean;
  /** Why the API refused, for a dialog that stays open on it. */
  error?: ReactNode;
}

const VARIANT_STYLES: Record<Variant, { iconBox: string; defaultIcon: ReactNode }> = {
  danger: {
    iconBox: "bg-danger/15 text-danger ring-1 ring-danger/30",
    defaultIcon: <AlertTriangle size={18} strokeWidth={2} />,
  },
  warning: {
    iconBox: "bg-warning/15 text-warning ring-1 ring-warning/30",
    defaultIcon: <AlertTriangle size={18} strokeWidth={2} />,
  },
  primary: {
    iconBox: "bg-primary/15 text-primary ring-1 ring-primary/30",
    defaultIcon: <Info size={18} strokeWidth={2} />,
  },
};

export function ConfirmDialog({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel,
  cancelLabel,
  variant = "danger",
  icon,
  isLoading = false,
  isChecking = false,
  error,
}: ConfirmDialogProps) {
  const { t } = useTranslation("common");
  const styles = VARIANT_STYLES[variant];

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !isLoading) onClose();
      }}
      size="sm"
      hideCloseButton
      // A compact card at every width — not the full-screen sheet the
      // form modals turn into on phones.
      fit
    >
      {/* Header and footer are HeroUI's own parts, not the ruled-off
          ModalHeader/ModalFooter of the form modals: this dialog has no
          rules and no safe-area padding. */}
      <HeroModal.Header className="m-0 flex flex-row items-center gap-3 pb-2 pt-6 px-(--modal-edge)">
        <div
          className={`w-10 h-10 rounded-[12px] flex items-center justify-center shrink-0 ${styles.iconBox}`}
        >
          {icon ?? styles.defaultIcon}
        </div>
        <span className="min-w-0 break-words text-lg font-semibold tracking-tight leading-tight">
          {title}
        </span>
      </HeroModal.Header>

      {description && (
        <ModalBody className="pb-2">
          {/* text-default-500 reads well in BOTH themes:
                dark  → #D1D5DB (light gray on near-black)
                light → #6B7280 (medium gray on near-white)
              whereas text-default-300 was nearly invisible in either
              — too dark in dark mode, too light in light mode. */}
          <div className="text-sm text-default-500 leading-relaxed">
            {description}
          </div>
          <ModalError>{error}</ModalError>
        </ModalBody>
      )}

      <HeroModal.Footer className="m-0 pt-5 pb-5 px-(--modal-edge) gap-2">
        <Button
          variant="outline"
          onPress={onClose}
          isDisabled={isLoading}
        >
          {cancelLabel ?? t("actions.cancel")}
        </Button>
        <Button
          variant={variant === "danger" ? "danger" : "primary"}
          className={
            variant === "warning"
              ? "[--button-bg:var(--warning)] [--button-bg-hover:var(--warning-hover)] [--button-bg-pressed:var(--warning-hover)] [--button-fg:var(--warning-foreground)]"
              : undefined
          }
          onPress={onConfirm}
          isLoading={isLoading || isChecking}
        >
          {confirmLabel ?? t("actions.confirm")}
        </Button>
      </HeroModal.Footer>
    </Modal>
  );
}
