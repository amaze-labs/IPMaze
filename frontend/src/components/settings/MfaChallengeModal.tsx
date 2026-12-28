import { ShieldCheck } from "lucide-react";
import { useState, type ComponentProps, type ReactNode } from "react";

import { IdentityProofForm } from "@/components/settings/IdentityProofForm";
import { Modal, ModalHeader } from "@/components/ui/Modal";

interface MfaChallengeModalProps
  extends Omit<ComponentProps<typeof IdentityProofForm>, "onCancel" | "initialError" | "isLocked"> {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  /** The muted line under the title: what the action applies to. */
  context?: ReactNode;
}

/** A small "prove it's you" modal in front of one action: turning MFA off, new
 *  recovery codes, removing a passkey. It closes once `onProof` resolves, and
 *  can't be closed before: the answer may be codes that are shown once. */
export function MfaChallengeModal({
  isOpen,
  onClose,
  title,
  context,
  onProof,
  ...form
}: MfaChallengeModalProps) {
  const [sending, setSending] = useState(false);

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="sm"
      fit
      isDismissable={!sending}
      isKeyboardDismissDisabled={sending}
      hideCloseButton={sending}
    >
      {(close) => (
        <>
          <ModalHeader icon={ShieldCheck} title={title} context={context} />
          <IdentityProofForm
            {...form}
            isLocked={sending}
            onCancel={close}
            onProof={async (proof) => {
              setSending(true);
              try {
                await onProof(proof);
                onClose();
              } finally {
                setSending(false);
              }
            }}
          />
        </>
      )}
    </Modal>
  );
}
