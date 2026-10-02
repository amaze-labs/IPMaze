import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Cable } from "lucide-react";

import { Bond } from "@/api/schemas";
import { connectBond, BondConnectResult } from "@/api/endpoints/bonds";
import { formatApiError } from "@/api/client";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import {
  Modal,
  ModalBody,
  ModalError,
  ModalFooter,
  ModalHeader,
} from "@/components/ui/Modal";
import { invalidateWiring } from "@/components/bonds/wiring";
import { fieldLabel } from "@/components/ui/fields";
import { plural } from "@/lib/utils";

interface ConnectBondModalProps {
  isOpen: boolean;
  onClose: () => void;
  bond: Bond | null;
  /** Candidate peer bonds (already filtered to valid pairings). */
  peers: Bond[];
  /** Human label for a peer bond (e.g. "core-sw · lag1"). */
  peerLabel: (b: Bond) => string;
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
      size="md"
      fit
    >
      {(close) => (
        <>
          {/* The context is the bond as its owner names it ("sw-core ·
              lag1"): the same label the peers are listed under. */}
          <ModalHeader
            title="Connect bond"
            context={
              bond ? <span className="font-mono">{peerLabel(bond)}</span> : undefined
            }
          />

          <ModalBody className="py-5">
            <div className="flex flex-col gap-5">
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
                  getTitle={(b) => <span className="font-mono">{peerLabel(b)}</span>}
                  inputClassName="font-mono"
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
                  Created {plural(result.created.length, "cable")}
                  {result.skipped.length > 0
                    ? `, skipped ${result.skipped.length}`
                    : ""}
                  .
                </div>
              )}

              <ModalError>{mutation.isError && formatApiError(mutation.error)}</ModalError>
            </div>
          </ModalBody>

          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {result ? "Done" : "Cancel"}
            </Button>
            {!result && (
              <ReadOnlyTooltip show={!canWrite}>
                <Button
                  type="button"
                  variant="primary"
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
    </Modal>
  );
}
