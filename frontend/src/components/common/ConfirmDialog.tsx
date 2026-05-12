import { ReactNode } from "react";
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import { AlertTriangle, Info } from "lucide-react";

type Variant = "danger" | "warning" | "primary";

interface ConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: Variant;
  icon?: ReactNode;
  isLoading?: boolean;
}

const VARIANT_STYLES: Record<Variant, { iconBox: string; defaultIcon: ReactNode }> = {
  danger: {
    iconBox: "bg-danger/15 text-danger ring-1 ring-danger/30",
    defaultIcon: <AlertTriangle size={20} strokeWidth={2} />,
  },
  warning: {
    iconBox: "bg-warning/15 text-warning ring-1 ring-warning/30",
    defaultIcon: <AlertTriangle size={20} strokeWidth={2} />,
  },
  primary: {
    iconBox: "bg-primary/15 text-primary ring-1 ring-primary/30",
    defaultIcon: <Info size={20} strokeWidth={2} />,
  },
};

export function ConfirmDialog({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  variant = "danger",
  icon,
  isLoading = false,
}: ConfirmDialogProps) {
  const styles = VARIANT_STYLES[variant];

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !isLoading) onClose();
      }}
      backdrop="blur"
      size="md"
      placement="center"
      hideCloseButton
      classNames={{
        base: "!rounded-3xl bg-content1/95 border border-foreground/[0.08]",
        backdrop: "bg-background/70 backdrop-blur-md",
      }}
    >
      <ModalContent>
        <ModalHeader className="flex items-center gap-3 pb-2 pt-6 px-6">
          <div
            className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${styles.iconBox}`}
          >
            {icon ?? styles.defaultIcon}
          </div>
          <span className="text-lg font-semibold tracking-tight leading-tight">
            {title}
          </span>
        </ModalHeader>

        {description && (
          <ModalBody className="pt-2 px-6">
            {/* text-default-500 reads well in BOTH themes:
                  dark  → #D1D5DB (light gray on near-black)
                  light → #6B7280 (medium gray on near-white)
                whereas text-default-300 was nearly invisible in either
                — too dark in dark mode, too light in light mode. */}
            <div className="text-sm text-default-500 leading-relaxed">
              {description}
            </div>
          </ModalBody>
        )}

        <ModalFooter className="pt-5 pb-5 px-6 gap-2">
          <Button
            variant="light"
            className="!rounded-2xl"
            onPress={onClose}
            isDisabled={isLoading}
          >
            {cancelLabel}
          </Button>
          <Button
            color={variant === "warning" ? "warning" : variant}
            className="!rounded-2xl font-medium"
            onPress={onConfirm}
            isLoading={isLoading}
          >
            {confirmLabel}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
