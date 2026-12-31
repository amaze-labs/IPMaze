import { CalendarX2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useTenant } from "@/auth/TenantContext";
import { ExportButton } from "@/components/common/ExportButton";
import { PageBanner } from "@/components/layout/PageBanner";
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
        <PageBanner icon={CalendarX2}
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
        </PageBanner>
      )}
      {workspace?.read_only_from && workspace.delete_after && (
        <PageBanner icon={CalendarX2} action={<ExportButton tenant={workspace.id} name={workspace.name} />}>
          {workspace.read_only
            ? t("deletion.workspaceReadOnly", { deleted: formatDate(workspace.delete_after) })
            : workspace.read_only_from === workspace.delete_after
              ? t("deletion.workspaceOnce", { deleted: formatDate(workspace.delete_after) })
              : t("deletion.workspace", {
                  readOnly: formatDate(workspace.read_only_from),
                  deleted: formatDate(workspace.delete_after),
                })}
        </PageBanner>
      )}
    </>
  );
}
