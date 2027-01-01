import { Mail } from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";

import { listMyInvitations } from "@/api/endpoints/invitations";
import { InvitationList } from "@/components/common/InvitationList";
import { Modal, ModalBody, ModalHeader } from "@/components/ui/Modal";

interface InvitationsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/** The signed-in user's pending workspace invitations: accept or decline. */
export function InvitationsModal({ isOpen, onClose }: InvitationsModalProps) {
  const { t } = useTranslation("tenants");
  const { data: invitations = [], isSuccess } = useQuery({
    queryKey: ["invitations"],
    queryFn: listMyInvitations,
    refetchOnWindowFocus: true,
  });

  // Close once nothing is left — after the last accept / decline, or when
  // a refetch finds the list emptied elsewhere (another tab, expiry).
  useEffect(() => {
    if (isOpen && isSuccess && invitations.length === 0) onClose();
  }, [isOpen, isSuccess, invitations.length, onClose]);

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="sm"
      fit
      aria-label={t("invitations.title")}
    >
      <ModalHeader
        icon={Mail}
        title={t("invitations.title")}
        context={t("invitations.context")}
      />
      <ModalBody className="py-5">
        <InvitationList invitations={invitations} />
      </ModalBody>
    </Modal>
  );
}
