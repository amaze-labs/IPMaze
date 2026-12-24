import type { ComponentProps, ReactNode } from "react";

import { IdentityProofForm } from "@/components/settings/IdentityProofForm";
import { Modal, ModalHeader } from "@/components/ui/Modal";

interface MfaChallengeModalProps
  extends Omit<ComponentProps<typeof IdentityProofForm>, "onCancel" | "initialError"> {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  /** The muted line under the title: what the action applies to. */
  context?: ReactNode;
}

/** A small "prove it's you" modal in front of one action: turning MFA off, new
 *  recovery codes, removing a passkey. It closes once `onProof` resolves. */
export function MfaChallengeModal({
  isOpen,
  onClose,
  title,
  context,
  onProof,
  ...form
}: MfaChallengeModalProps) {
  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="sm"
      fit
    >
      {(close) => (
        <>
          <ModalHeader title={title} context={context} />
          <IdentityProofForm
            {...form}
            onCancel={close}
            onProof={async (proof) => {
              await onProof(proof);
              onClose();
            }}
          />
        </>
      )}
    </Modal>
  );
}
