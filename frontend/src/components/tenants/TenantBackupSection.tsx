import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, Upload, Database } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { importAll } from "@/api/endpoints/transfer";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ModalSection } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { downloadExport } from "@/lib/downloadExport";
import { IMPORT_ACCEPT } from "@/lib/importFile";

interface TenantBackupSectionProps {
  tenantId: string;
  tenantName: string;
  /** False: only the export, for a member who isn't an admin or a workspace
   *  that is read-only. */
  canImport: boolean;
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
 * The "Backup & restore" panel for the tenant settings page. Mirrors
 * the personal Data tab in SettingsModal, but every call targets THIS tenant
 * ({ tenant: tenantId }) regardless of the active workspace. The parent gates
 * rendering on the caller's role; the backend enforces it too (403).
 */
export function TenantBackupSection({
  tenantId,
  tenantName,
  canImport,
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
      await downloadExport(tenantId, tenantName);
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
        new ApiError(
          0,
          err instanceof SyntaxError
            ? t("backup.notObject")
            : err instanceof Error ? err.message : t("backup.unreadable"),
        ),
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
    <ModalSection icon={Database} title={t("backup.title")}>
      <p className="-mt-2 text-xs leading-relaxed text-default-500">
        <Trans
          t={t}
          i18nKey={canImport ? "backup.intro" : "backup.introExport"}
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
        {canImport && (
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
        )}
        <input
          ref={fileInputRef}
          type="file"
          accept={IMPORT_ACCEPT}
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
