import { useEffect, useState } from "react";
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Select,
  SelectItem,
} from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Bond, BOND_MODES, BondMode } from "@/api/schemas";
import { createBond, updateBond } from "@/api/endpoints/bonds";
import { ApiError } from "@/api/client";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { invalidateWiring } from "@/components/bonds/wiring";

interface BondFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Create: bind the given members under this parent. */
  parent?: { appliance_id?: string; host_id?: string };
  memberIds?: string[];
  /** Edit: rename / change mode of an existing bond (membership unchanged). */
  bond?: Bond | null;
  /** Called after a successful create/edit (e.g. to clear a selection). */
  onDone?: () => void;
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};

const MODE_LABEL: Record<BondMode, string> = {
  lacp: "LACP (802.3ad)",
  static: "Static",
  "active-backup": "Active-backup",
};

function formatApiError(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) {
    return "A bond with this name already exists here.";
  }
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

export function BondFormModal({
  isOpen,
  onClose,
  parent,
  memberIds,
  bond,
  onDone,
}: BondFormModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!bond;

  const [name, setName] = useState("");
  const [mode, setMode] = useState<BondMode>("lacp");

  useEffect(() => {
    if (isOpen) {
      setName(bond?.name ?? "");
      setMode((bond?.mode as BondMode) ?? "lacp");
    }
  }, [isOpen, bond]);

  const mutation = useMutation({
    mutationFn: async () => {
      if (isEdit) {
        return updateBond(bond!.id, { name: name.trim(), mode });
      }
      return createBond({
        name: name.trim(),
        mode,
        appliance_id: parent?.appliance_id,
        host_id: parent?.host_id,
        member_ids: memberIds ?? [],
      });
    },
    onSuccess: () => {
      invalidateWiring(queryClient);
      onDone?.();
      onClose();
    },
  });

  const memberCount = memberIds?.length ?? bond?.member_ids.length ?? 0;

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
                {isEdit ? "Edit bond" : "New bond"}
              </span>
              <span className="text-xl font-semibold tracking-tight font-mono leading-tight">
                {isEdit ? bond!.name : `Bond ${memberCount} members`}
              </span>
            </ModalHeader>

            <ModalBody className="py-5">
              <div className="space-y-5">
                <div>
                  <label htmlFor="bond-name" className={fieldLabel}>
                    Name
                  </label>
                  <Input
                    id="bond-name"
                    aria-label="Bond name"
                    value={name}
                    onValueChange={setName}
                    placeholder="e.g. bond0 / lag1"
                    variant="bordered"
                    radius="md"
                    autoFocus
                    classNames={inputClassNames}
                  />
                </div>
                <div>
                  <label htmlFor="bond-mode" className={fieldLabel}>
                    Mode
                  </label>
                  <Select
                    id="bond-mode"
                    aria-label="Bond mode"
                    variant="bordered"
                    radius="md"
                    selectedKeys={[mode]}
                    onChange={(e) => setMode(e.target.value as BondMode)}
                    disallowEmptySelection
                    classNames={{ trigger: inputClassNames.inputWrapper }}
                  >
                    {BOND_MODES.map((m) => (
                      <SelectItem key={m}>{MODE_LABEL[m]}</SelectItem>
                    ))}
                  </Select>
                </div>

                {!isEdit && (
                  <p className="text-[11px] text-default-500 pl-1">
                    Grouping{" "}
                    <span className="text-foreground font-medium">
                      {memberCount}
                    </span>{" "}
                    {parent?.host_id ? "interfaces" : "ports"} into one logical
                    link.
                  </p>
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
                Cancel
              </Button>
              <ReadOnlyTooltip show={!canWrite}>
                <Button
                  type="button"
                  color="primary"
                  className="!rounded-2xl shadow-glow-sm font-medium"
                  isLoading={mutation.isPending}
                  isDisabled={!canWrite || name.trim() === ""}
                  onPress={() => mutation.mutate()}
                >
                  {isEdit ? "Save changes" : "Create bond"}
                </Button>
              </ReadOnlyTooltip>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
