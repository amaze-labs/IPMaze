import { useState } from "react";
import { toast } from "@heroui/react";
import { Download } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ApiError, formatApiError } from "@/api/client";
import { Button } from "@/components/ui/Button";
import { downloadExport } from "@/lib/downloadExport";
import { ERROR_TOAST_MS } from "@/lib/mutationErrors";

/** Saves one workspace's export, whichever one is open: `tenant` null is
 *  Personal. `name` is what a screen reader hears. */
export function ExportButton({ tenant, name }: { tenant: string | null; name: string }) {
  const { t } = useTranslation("settings");
  const [isExporting, setIsExporting] = useState(false);

  const save = async () => {
    setIsExporting(true);
    try {
      await downloadExport(tenant, tenant === null ? undefined : name);
    } catch (err) {
      // A 401 already logs the user out.
      if (!(err instanceof ApiError && err.status === 401)) {
        toast.danger(formatApiError(err), { timeout: ERROR_TOAST_MS });
      }
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="shrink-0"
      startContent={<Download size={14} />}
      aria-label={t("deleteAccount.exportOf", { name })}
      isLoading={isExporting}
      onPress={() => void save()}
    >
      {t("deleteAccount.export")}
    </Button>
  );
}
