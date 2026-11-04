import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, Upload } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { exportAll, importAll } from "@/api/endpoints/transfer";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ModalSection } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";

interface TenantBackupSectionProps {
  tenantId: string;
  tenantName: string;
  /** An error that is not a mutation's (export, a file read); the import's
   *  is the cache's toast (#287). */
  onError: (err: unknown) => void;
}

type ImportCounts = {
  sites: number;
  wifis: number;
  labels: number;
  clusters: number;
  networks: number;
  hosts: number;
  interfaces: number;
  vips: number;
};

/**
 * Admin-only "Backup & restore" panel for the tenant settings page. Mirrors
 * the personal Data tab in SettingsModal, but every call targets THIS tenant
 * ({ tenant: tenantId }) regardless of the active workspace. The parent gates
 * rendering on the caller's admin role; the backend enforces it too (403).
 */
export function TenantBackupSection({
  tenantId,
  tenantName,
  onError,
}: TenantBackupSectionProps) {
  const { t } = useTranslation(["tenants", "common"]);
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportCounts | null>(null);
  // Parsed-but-not-yet-confirmed import doc; presence opens the confirm.
  const [pendingImport, setPendingImport] = useState<unknown>(null);

  const onExport = async () => {
    setImportResult(null);
    setIsExporting(true);
    try {
      const doc = await exportAll({ tenant: tenantId });
      const date = new Date().toISOString().slice(0, 10);
      // Slugify the tenant name for a friendly filename.
      const slug =
        tenantName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "") || "tenant";
      const blob = new Blob([JSON.stringify(doc, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ipmaze-${slug}-export-${date}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (err) {
      onError(err);
    } finally {
      setIsExporting(false);
    }
  };

  const onFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setImportResult(null);
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== "object" || parsed === null) {
        throw new Error(t("backup.notObject"));
      }
      const schema = (parsed as { $schema?: unknown }).$schema;
      if (schema !== "ipmaze-export-v1") {
        throw new Error(t("backup.badSchema", { got: String(schema) }));
      }
      setPendingImport(parsed);
    } catch (err) {
      onError(
        err instanceof Error
          ? new ApiError(0, err.message)
          : new ApiError(0, t("backup.unreadable")),
      );
    }
  };

  const importMutation = useMutation({
    mutationFn: async () => {
      if (!pendingImport) throw new Error(t("backup.noImport"));
      return importAll(pendingImport, true, { tenant: tenantId });
    },
    onSuccess: (summary) => {
      setImportResult(summary.imported);
      setPendingImport(null);
      // The whole tenant dataset changed → every cached list/detail is stale.
      queryClient.invalidateQueries();
    },
    onError: () => setPendingImport(null),
  });

  return (
    <ModalSection title={t("backup.title")}>
      <p className="-mt-2 text-xs leading-relaxed text-default-500">
        <Trans
          t={t}
          i18nKey="backup.intro"
          values={{ name: tenantName }}
          components={{
            name: <span className="text-foreground font-medium" />,
            danger: <span className="text-danger" />,
          }}
        />
      </p>

      {importResult && (
        <p className="text-[11px] text-success">
          {t("backup.imported", importResult)}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          startContent={<Download size={14} />}
          className="font-medium"
          isLoading={isExporting}
          onPress={onExport}
        >
          {t("backup.export")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          startContent={<Upload size={14} />}
          className="font-medium"
          isDisabled={importMutation.isPending}
          onPress={() => fileInputRef.current?.click()}
        >
          {t("backup.import")}
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={onFileSelected}
        />
      </div>

      <ConfirmDialog
        isOpen={!!pendingImport}
        onClose={() => setPendingImport(null)}
        onConfirm={() => importMutation.mutate()}
        title={t("backup.confirmTitle", { name: tenantName })}
        description={
          <Trans
            t={t}
            i18nKey="backup.confirmDescription"
            components={{ b: <span className="text-foreground font-medium" /> }}
          />
        }
        confirmLabel={t("backup.confirmLabel")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Upload size={18} strokeWidth={2} />}
        isLoading={importMutation.isPending}
      />
    </ModalSection>
  );
}
