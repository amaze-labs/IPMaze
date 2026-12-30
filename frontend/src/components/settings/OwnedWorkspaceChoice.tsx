import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { formatApiError } from "@/api/client";
import { deletedOn, type DeletionDates, type DeletionWorkspace } from "@/api/endpoints/accountDeletion";
import { addTenantOwner, listTenantMembers } from "@/api/endpoints/tenants";
import { ExportButton } from "@/components/common/ExportButton";
import { NewOwnerSelect } from "@/components/tenants/NewOwnerSelect";
import { Button } from "@/components/ui/Button";
import { ModalError } from "@/components/ui/Modal";
import { formatDate } from "@/lib/formatDate";
import { memberName } from "@/lib/memberRole";

interface OwnedWorkspaceChoiceProps {
  workspace: DeletionWorkspace;
  dates: DeletionDates | null;
  /** They chose to delete it with the account. */
  isDeleted: boolean;
  onDeletedChange: (isDeleted: boolean) => void;
  isDisabled: boolean;
  /** Naming the new owner: the dialog must stay open. */
  onBusyChange: (isBusy: boolean) => void;
  /** Somebody else owns it now: it stays. */
  onHandedOver: (newOwner: string) => Promise<void>;
}

/** A workspace that goes with the account unless somebody else becomes an
 *  owner of it (#738). Nothing is chosen for them. */
export function OwnedWorkspaceChoice({
  workspace,
  dates,
  isDeleted,
  onDeletedChange,
  isDisabled,
  onBusyChange,
  onHandedOver,
}: OwnedWorkspaceChoiceProps) {
  const { t } = useTranslation(["settings", "common"]);
  const id = useId();
  const queryClient = useQueryClient();
  const [isHandingOver, setIsHandingOver] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const hasOthers = workspace.other_members > 0;
  const day = deletedOn(workspace, dates);

  const members = useQuery({
    queryKey: ["tenant", workspace.id, "members"],
    queryFn: () => listTenantMembers(workspace.id),
    enabled: isHandingOver,
    staleTime: 0,
  });
  const candidates = members.data?.filter((m) => !m.is_owner) ?? [];

  const handOver = useMutation({
    meta: { errorToast: false }, // shown on the row (#287)
    mutationFn: async (userId: string) => {
      const newOwner = await addTenantOwner(workspace.id, userId);
      void queryClient.invalidateQueries({ queryKey: ["tenant", workspace.id] });
      await onHandedOver(memberName(newOwner));
    },
    onMutate: () => onBusyChange(true),
    onSettled: () => onBusyChange(false),
  });

  const choose = (deleted: boolean) => {
    setIsHandingOver(!deleted);
    onDeletedChange(deleted);
    handOver.reset();
  };

  const error = handOver.error ?? members.error;

  return (
    <li>
      <fieldset
        className="space-y-3 px-3 py-3 text-sm"
        aria-describedby={`${id}-why`}
        disabled={isDisabled || handOver.isPending}
      >
        <legend className="sr-only">{workspace.name}</legend>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <p className="break-words font-medium">{workspace.name}</p>
            <div id={`${id}-why`} className="space-y-1 text-xs leading-relaxed text-default-500">
              {hasOthers && (
                <p>
                  {t("deleteAccount.otherMembers", { count: workspace.other_members })}
                  {workspace.other_admins > 0 &&
                    ` · ${t("deleteAccount.otherAdmins", { count: workspace.other_admins })}`}
                </p>
              )}
              <p>
                {workspace.others_until
                  ? t("deleteAccount.ownersGoToo", { date: formatDate(workspace.others_until) })
                  : t("deleteAccount.onlyOwner")}{" "}
                {hasOthers &&
                  t(
                    workspace.other_admins > 0
                      ? "deleteAccount.goesDespiteAdmins"
                      : "deleteAccount.goesForAll",
                  )}
              </p>
            </div>
          </div>
          <ExportButton tenant={workspace.id} name={workspace.name} />
        </div>

        {hasOthers && (
          <div className="space-y-2">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name={id}
                className="accent-primary"
                checked={isHandingOver}
                onChange={() => choose(false)}
              />
              {t("deleteAccount.handOver")}
            </label>
            {isHandingOver && (
              <div className="space-y-2 pl-5">
                {members.isSuccess && candidates.length === 0 ? (
                  <p className="text-xs leading-relaxed text-default-500">
                    {t("deleteAccount.nobodyToOwn")}
                  </p>
                ) : (
                  <>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                      <NewOwnerSelect
                        className="min-w-0 flex-1"
                        members={candidates}
                        value={chosen}
                        onChange={(userId) => {
                          setChosen(userId);
                          handOver.reset();
                        }}
                        isDisabled={!members.isSuccess || isDisabled || handOver.isPending}
                      />
                      <Button
                        type="button"
                        variant="primary"
                        className="shrink-0"
                        isDisabled={!chosen || isDisabled}
                        isLoading={handOver.isPending}
                        onPress={() => chosen && handOver.mutate(chosen)}
                      >
                        {t("deleteAccount.handOverNow")}
                      </Button>
                    </div>
                    <p className="text-xs leading-relaxed text-default-500">
                      {t("deleteAccount.handOverHint")}
                    </p>
                  </>
                )}
                <ModalError>{error && formatApiError(error)}</ModalError>
              </div>
            )}
          </div>
        )}

        <div className="space-y-1">
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="radio"
              name={id}
              className="accent-primary"
              checked={isDeleted}
              onChange={() => choose(true)}
            />
            {t("deleteAccount.deleteWithMe")}
          </label>
          {isDeleted && (day || hasOthers) && (
            <p className="pl-5 text-xs leading-relaxed text-default-500">
              {!hasOthers
                ? day && t("deleteAccount.deletedOn", { date: formatDate(day) })
                : day
                  ? t("deleteAccount.readUntil", { date: formatDate(day) })
                  : t("deleteAccount.atOnce")}
            </p>
          )}
        </div>
      </fieldset>
    </li>
  );
}
