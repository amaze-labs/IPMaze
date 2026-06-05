import { useEffect, useState } from "react";
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Cable } from "lucide-react";

import { Bond } from "@/api/schemas";
import { connectBond, BondConnectResult } from "@/api/endpoints/bonds";
import { ApiError } from "@/api/client";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { invalidateWiring } from "@/components/bonds/wiring";

interface ConnectBondModalProps {
  isOpen: boolean;
  onClose: () => void;
  bond: Bond | null;
  /** Candidate peer bonds (already filtered to valid pairings). */
  peers: Bond[];
  /** Human label for a peer bond (e.g. "core-sw · lag1"). */
  peerLabel: (b: Bond) => string;
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

function formatApiError(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

export function ConnectBondModal({
  isOpen,
  onClose,
  bond,
  peers,
  peerLabel,
}: ConnectBondModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const [peerId, setPeerId] = useState("");
  const [result, setResult] = useState<BondConnectResult | null>(null);

  useEffect(() => {
    if (isOpen) {
      setPeerId("");
      setResult(null);
    }
  }, [isOpen]);

  const mutation = useMutation({
    mutationFn: async () => {
      if (!bond) throw new Error("No bond");
      return connectBond(bond.id, peerId);
    },
    onSuccess: (res) => {
      setResult(res);
      invalidateWiring(queryClient);
    },
  });

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      backdrop="blur"
      size="md"
      placement="center"
      classNames={{
        base: "my-0 sm:my-8 rounded-none sm:rounded-large h-[100dvh] sm:h-auto max-h-[100dvh] sm:max-h-[85vh] bg-content1/95 border border-foreground/[0.08]",
        wrapper: "items-end sm:items-center !p-0 sm:p-4",
        backdrop: "bg-background/70 backdrop-blur-md",
        header: "border-b border-foreground/[0.06] pt-safe-modal sm:!pt-3",
        footer: "border-t border-foreground/[0.06] pb-safe-modal sm:!pb-3",
        closeButton: "hover:bg-foreground/[0.06] top-safe-modal sm:!top-2",
      }}
    >
      <ModalContent>
        {(close) => (
          <>
            <ModalHeader className="flex flex-col gap-0.5 pb-4">
              <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
                Connect bond
              </span>
              <span className="text-xl font-semibold tracking-tight font-mono leading-tight">
                {bond ? bond.name : "Connect"}
              </span>
            </ModalHeader>

            <ModalBody className="py-5">
              <div className="space-y-5">
                <div>
                  <label htmlFor="peer-bond" className={fieldLabel}>
                    Peer bond
                  </label>
                  <EntityAutocomplete<Bond>
                    id="peer-bond"
                    ariaLabel="Peer bond"
                    items={peers}
                    value={peerId}
                    onChange={(id) => setPeerId(id ?? "")}
                    getKey={(b) => b.id}
                    searchText={(b) => peerLabel(b)}
                    sortBy={(a, b) =>
                      peerLabel(a).localeCompare(peerLabel(b), undefined, {
                        sensitivity: "base",
                      })
                    }
                    getTitle={(b) => peerLabel(b)}
                    getDescription={(b) =>
                      `${b.member_ids.length} members · ${b.mode}`
                    }
                    placeholder="Select a bond to cable to"
                    emptyPlaceholder="No compatible bonds"
                  />
                  <p className="text-[11px] text-default-500 mt-1.5 pl-1">
                    Members are cabled pairwise; endpoints already connected are
                    skipped.
                  </p>
                </div>

                {result && (
                  <div className="rounded-lg bg-success/10 border border-success/20 px-3 py-2 text-xs text-success">
                    Created {result.created.length} cable
                    {result.created.length === 1 ? "" : "s"}
                    {result.skipped.length > 0
                      ? `, skipped ${result.skipped.length}`
                      : ""}
                    .
                  </div>
                )}

                {mutation.isError && (
                  <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                    {formatApiError(mutation.error)}
                  </div>
                )}
              </div>
            </ModalBody>

            <ModalFooter className="pt-4">
              <Button variant="light" className="!rounded-2xl" onPress={close}>
                {result ? "Done" : "Cancel"}
              </Button>
              {!result && (
                <ReadOnlyTooltip show={!canWrite}>
                  <Button
                    type="button"
                    color="primary"
                    className="!rounded-2xl shadow-glow-sm font-medium"
                    startContent={<Cable size={15} />}
                    isLoading={mutation.isPending}
                    isDisabled={!canWrite || !peerId}
                    onPress={() => mutation.mutate()}
                  >
                    Connect
                  </Button>
                </ReadOnlyTooltip>
              )}
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
