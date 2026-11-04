import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { MyInvitation } from "@/api/schemas";
import {
  acceptInvitation,
  declineInvitation,
  listMyInvitations,
} from "@/api/endpoints/invitations";
import { useTenant } from "@/auth/TenantContext";
import { ROLE_LABEL } from "@/components/layout/TenantSwitcher";
import { Button } from "@/components/ui/Button";
import { Modal, ModalBody, ModalHeader } from "@/components/ui/Modal";

interface InvitationsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/** The signed-in user's pending workspace invitations: accept or decline. */
export function InvitationsModal({ isOpen, onClose }: InvitationsModalProps) {
  const queryClient = useQueryClient();
  const { refreshTenants, setActiveTenant } = useTenant();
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

  // Settled, not just succeeded: a failed accept / decline (the invitation
  // was cancelled or expired meanwhile) must drop the dead row too. The
  // refetch's own failure is not the action's — invalidateQueries swallows it.
  const refetchInvitations = () =>
    queryClient.invalidateQueries({ queryKey: ["invitations"] });

  const accept = useMutation({
    mutationFn: (id: string) => acceptInvitation(id),
    onSuccess: async (outcome) => {
      // Pull the new membership first, then switch into the workspace
      // (setActiveTenant validates against the refreshed list).
      // refreshTenants never throws: the accept already happened, so
      // nothing after it may turn into an error toast.
      await refreshTenants();
      setActiveTenant(outcome.tenant_id);
    },
    onSettled: refetchInvitations,
  });

  const decline = useMutation({
    mutationFn: (id: string) => declineInvitation(id),
    onSettled: refetchInvitations,
  });

  const busy = accept.isPending || decline.isPending;

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="md"
      fit
    >
      <ModalHeader
        title="Pending invitations"
        context="Workspaces that invited you to join."
      />
      <ModalBody className="py-5">
        <ul className="space-y-4">
          {invitations.map((inv: MyInvitation) => (
            <li
              key={inv.id}
              className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {inv.tenant_name}
                </p>
                <p className="text-[13px] text-default-500">
                  Invited by {inv.invited_by ?? "someone"} as{" "}
                  {ROLE_LABEL[inv.role]}
                </p>
                <p className="text-[13px] text-default-400">
                  expires {new Date(inv.expires_at).toLocaleDateString()}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button
                  variant="outline"
                  isDisabled={busy}
                  isLoading={decline.isPending && decline.variables === inv.id}
                  onPress={() => decline.mutate(inv.id)}
                >
                  Decline
                </Button>
                <Button
                  variant="primary"
                  isDisabled={busy}
                  isLoading={accept.isPending && accept.variables === inv.id}
                  onPress={() => accept.mutate(inv.id)}
                >
                  Accept
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </ModalBody>
    </Modal>
  );
}
