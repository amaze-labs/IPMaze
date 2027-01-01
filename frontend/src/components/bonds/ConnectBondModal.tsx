import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Cable } from "lucide-react";

import type { Bond, Choice } from "@/api/schemas";
import { connectBond, BondConnectResult } from "@/api/endpoints/bonds";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useChoices } from "@/components/common/useChoices";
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
import { ownedName } from "@/lib/choices";
import { memberTypes } from "@/lib/portMedia";

interface ConnectBondModalProps {
  isOpen: boolean;
  onClose: () => void;
  bond: Bond | null;
}

export function ConnectBondModal({
  isOpen,
  onClose,
  bond,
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

  // The far bonds come with the ones that take the same plug first, as in the
  // other two dialogs; the bond itself is named the way they are.
  const { items, get, remote } = useChoices(
    "bond",
    { bond_id: bond?.id },
    { value: peerId, label: ownedName, beside: bond ? [bond.id] : [], enabled: isOpen && !!bond },
  );
  const own = get(bond?.id);
  const typesOf = (b: Choice) => (b.members?.length ? ` · ${memberTypes(b.members) || t("common:cable.typeNotRecorded")}` : "");
  // Members are cabled in order: the first with the first.
  const differ = !!get(peerId)?.other;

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
              bond ? (
                <>
                  <span className="font-mono">{own ? ownedName(own) : bond.name}</span>
                  {own && typesOf(own)}
                </>
              ) : undefined
            }
          />

          <ModalBody className="py-5">
            <div className="flex flex-col gap-5">
              <div>
                <label htmlFor="peer-bond" className={fieldLabel}>
                  {t("connectBond.peer")}
                </label>
                <EntityAutocomplete<Choice>
                  id="peer-bond"
                  ariaLabel={t("connectBond.peer")}
                  items={items}
                  remote={remote}
                  value={peerId}
                  onChange={(id) => setPeerId(id ?? "")}
                  getKey={(b) => b.id}
                  searchText={ownedName}
                  getTitle={(b) => <span className="font-mono">{ownedName(b)}</span>}
                  inputClassName="font-mono"
                  getDescription={(b) =>
                    t("connectBond.peerDescription", { count: b.members?.length ?? 0, mode: b.type }) + typesOf(b)
                  }
                  placeholder={t("connectBond.placeholder")}
                  emptyPlaceholder={t("connectBond.empty")}
                />
                <p className="text-[11px] text-default-500 mt-1.5 pl-1">
                  {t("connectBond.hint")}
                </p>
                {differ && <p className="mt-1.5 pl-1 text-xs text-warning">{t("common:cable.differentTypes")}</p>}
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
