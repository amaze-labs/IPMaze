import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Cable } from "lucide-react";

import { Bond } from "@/api/schemas";
import { connectBond, BondConnectResult } from "@/api/endpoints/bonds";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import {
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
} from "@/components/ui/Modal";
import { invalidateWiring } from "@/components/bonds/wiring";
import { fieldLabel } from "@/components/ui/fields";
import { locale } from "@/i18n";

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
  const { t } = useTranslation(["hosts", "common"]);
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
      if (!bond) throw new Error(t("connectBond.noBond"));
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
            icon={Cable}
            title={t("connectBond.title")}
            context={
              bond ? <span className="font-mono">{peerLabel(bond)}</span> : undefined
            }
          />

          <ModalBody className="py-5">
            <div className="flex flex-col gap-5">
              <div>
                <label htmlFor="peer-bond" className={fieldLabel}>
                  {t("connectBond.peer")}
                </label>
                <EntityAutocomplete<Bond>
                  id="peer-bond"
                  ariaLabel={t("connectBond.peer")}
                  items={peers}
                  value={peerId}
                  onChange={(id) => setPeerId(id ?? "")}
                  getKey={(b) => b.id}
                  searchText={(b) => peerLabel(b)}
                  sortBy={(a, b) =>
                    peerLabel(a).localeCompare(peerLabel(b), locale(), {
                      sensitivity: "base",
                    })
                  }
                  getTitle={(b) => <span className="font-mono">{peerLabel(b)}</span>}
                  inputClassName="font-mono"
                  getDescription={(b) =>
                    t("connectBond.peerDescription", { count: b.member_ids.length, mode: b.mode })
                  }
                  placeholder={t("connectBond.placeholder")}
                  emptyPlaceholder={t("connectBond.empty")}
                />
                <p className="text-[11px] text-default-500 mt-1.5 pl-1">
                  {t("connectBond.hint")}
                </p>
              </div>

              {result && (
                <div className="rounded-lg bg-success/10 border border-success/20 px-3 py-2 text-xs text-success">
                  {result.skipped.length > 0
                    ? t("connectBond.createdSkipped", { count: result.created.length, skipped: result.skipped.length })
                    : t("connectBond.created", { count: result.created.length })}
                </div>
              )}

            </div>
          </ModalBody>

          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {result ? t("common:actions.done") : t("common:actions.cancel")}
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
                  {t("common:actions.connect")}
                </Button>
              </ReadOnlyTooltip>
            )}
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
