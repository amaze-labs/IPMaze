import type { ReactNode } from "react";
import { CalendarX2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useTenant } from "@/auth/TenantContext";
import { ExportButton } from "@/components/common/ExportButton";
import { Button } from "@/components/ui/Button";
import { formatDate } from "@/lib/formatDate";
import { useCancelDeletion } from "@/lib/useCancelDeletion";
import { useDeletionText } from "@/lib/useDeletionText";

/** Said on every page while the account, or the open workspace, has a day on
 *  which it will be deleted (#681). Both can be true. */
export function DeletionBanner() {
  const { t } = useTranslation("layout");
  const { tenants, activeTenantId } = useTenant();
  const cancel = useCancelDeletion();
  const account = useDeletionText();
  const workspace = tenants.find((w) => w.id === activeTenantId);

  return (
    <>
      {account && (
        <Banner
          action={
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              isLoading={cancel.isPending}
              onPress={() => cancel.mutate()}
            >
              {t("deletion.cancel")}
            </Button>
          }
        >
          {account}
        </Banner>
      )}
      {workspace?.read_only_from && workspace.delete_after && (
        <Banner action={<ExportButton tenant={workspace.id} name={workspace.name} />}>
          {workspace.read_only
            ? t("deletion.workspaceReadOnly", { deleted: formatDate(workspace.delete_after) })
            : workspace.read_only_from === workspace.delete_after
              ? t("deletion.workspaceOnce", { deleted: formatDate(workspace.delete_after) })
              : t("deletion.workspace", {
                  readOnly: formatDate(workspace.read_only_from),
                  deleted: formatDate(workspace.delete_after),
                })}
        </Banner>
      )}
    </>
  );
}

function Banner({ action, children }: { action: ReactNode; children: ReactNode }) {
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-warning/30 bg-warning/10 px-4 py-2 text-sm text-default-700"
    >
      <span className="flex min-w-0 items-center gap-2">
        <CalendarX2 size={15} className="shrink-0 text-warning" aria-hidden />
        <span>{children}</span>
      </span>
      {action}
    </div>
  );
}
