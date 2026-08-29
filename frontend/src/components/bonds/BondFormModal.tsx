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
import { ChevronDown, ChevronUp } from "lucide-react";

import { Bond, BOND_MODES, BondMode } from "@/api/schemas";
import { createBond, updateBond } from "@/api/endpoints/bonds";
import { ApiError } from "@/api/client";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { invalidateWiring } from "@/components/bonds/wiring";

/** A bond member as shown in the ordered list: the port / interface id plus
 *  the label the parent form renders for it ("eth0", "Port 3 · uplink"). */
export interface BondMember {
  id: string;
  label: string;
}

interface BondFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Create: bind the given members under this parent. */
  parent?: { appliance_id?: string; host_id?: string };
  /** Members in their initial order (create: selection order; edit: the
   *  bond's current order). The list is reorderable; its final order is what
   *  gets saved as `member_ids`. */
  members?: BondMember[];
  /** Edit: rename / change mode / reorder an existing bond. */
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

/** Move the item at `from` to `to`, returning a new array. */
function moveItem<T>(arr: T[], from: number, to: number): T[] {
  if (to < 0 || to >= arr.length || from === to) return arr;
  const next = [...arr];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function BondFormModal({
  isOpen,
  onClose,
  parent,
  members,
  bond,
  onDone,
}: BondFormModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!bond;

  const [name, setName] = useState("");
  const [mode, setMode] = useState<BondMode>("lacp");
  // Member order as it will be saved. Reset from `members` on every open so
  // a cancelled reorder doesn't leak into the next session of the modal.
  const [ordered, setOrdered] = useState<BondMember[]>([]);

  useEffect(() => {
    if (isOpen) {
      setName(bond?.name ?? "");
      setMode((bond?.mode as BondMode) ?? "lacp");
      setOrdered(members ?? []);
    }
    // `members` is rebuilt by the parent on every render; keying the reset
    // on the modal opening (and the bond) is what we want.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, bond]);

  const mutation = useMutation({
    mutationFn: async () => {
      const member_ids = ordered.map((m) => m.id);
      if (isEdit) {
        return updateBond(bond!.id, {
          name: name.trim(),
          mode,
          // Only send the order when the parent gave us the members —
          // otherwise leave membership untouched (legacy callers).
          ...(members ? { member_ids } : {}),
        });
      }
      return createBond({
        name: name.trim(),
        mode,
        appliance_id: parent?.appliance_id,
        host_id: parent?.host_id,
        member_ids,
      });
    },
    onSuccess: () => {
      invalidateWiring(queryClient);
      onDone?.();
      onClose();
    },
  });

  const memberCount = ordered.length || bond?.member_ids.length || 0;
  const isHostBond = !!(parent?.host_id ?? bond?.host_id);
  const memberNoun = isHostBond ? "interfaces" : "ports";
  const isActiveBackup = mode === "active-backup";

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      backdrop="blur"
      size="md"
      placement="center"
      scrollBehavior="inside"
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
                {isEdit ? bond!.name : `Bond ${memberCount} ${memberNoun}`}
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

                {/* Ordered members. For active-backup the first entry is the
                    primary and the rest is the failover order; for every mode
                    the order also decides how members pair up when cabling
                    bond to bond. */}
                {ordered.length > 0 && (
                  <div>
                    <label className={fieldLabel}>
                      {isActiveBackup ? "Failover order" : "Members"}
                    </label>
                    <ol
                      aria-label="Bond members in order"
                      className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] divide-y divide-foreground/[0.05] overflow-hidden"
                    >
                      {ordered.map((m, i) => (
                        <li
                          key={m.id}
                          className="px-3 py-2 flex items-center gap-2.5"
                        >
                          <span className="w-5 text-[10px] font-mono text-default-400 text-right tabular-nums shrink-0">
                            {i + 1}
                          </span>
                          <span className="flex-1 min-w-0 font-mono text-xs font-medium truncate">
                            {m.label}
                          </span>
                          {isActiveBackup && (
                            <span
                              className={
                                i === 0
                                  ? "text-[9px] uppercase tracking-wider font-medium px-1.5 py-0.5 rounded-full bg-primary/15 border border-primary/30 text-primary"
                                  : "text-[9px] uppercase tracking-wider font-medium px-1.5 py-0.5 rounded-full bg-foreground/[0.04] border border-foreground/[0.08] text-default-500"
                              }
                            >
                              {i === 0 ? "Primary" : `Backup ${i}`}
                            </span>
                          )}
                          <div className="flex items-center shrink-0">
                            <Button
                              type="button"
                              isIconOnly
                              size="sm"
                              variant="light"
                              radius="full"
                              className="h-6 w-6 min-w-6 text-default-400 hover:text-foreground"
                              isDisabled={!canWrite || i === 0}
                              onPress={() =>
                                setOrdered((prev) => moveItem(prev, i, i - 1))
                              }
                              aria-label={`Move ${m.label} up`}
                            >
                              <ChevronUp size={13} />
                            </Button>
                            <Button
                              type="button"
                              isIconOnly
                              size="sm"
                              variant="light"
                              radius="full"
                              className="h-6 w-6 min-w-6 text-default-400 hover:text-foreground"
                              isDisabled={!canWrite || i === ordered.length - 1}
                              onPress={() =>
                                setOrdered((prev) => moveItem(prev, i, i + 1))
                              }
                              aria-label={`Move ${m.label} down`}
                            >
                              <ChevronDown size={13} />
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ol>
                    <p className="text-[11px] text-default-500 pl-1 mt-1.5">
                      {isActiveBackup
                        ? `The first ${isHostBond ? "interface" : "port"} carries traffic; the others take over in this order.`
                        : "Members pair up in this order when a bond is cabled to another bond."}
                    </p>
                  </div>
                )}

                {!isEdit && ordered.length === 0 && (
                  <p className="text-[11px] text-default-500 pl-1">
                    Grouping{" "}
                    <span className="text-foreground font-medium">
                      {memberCount}
                    </span>{" "}
                    {memberNoun} into one logical link.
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
