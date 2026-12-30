import { useRef, useState } from "react";
import { toast } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, Upload, Database } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { importAll } from "@/api/endpoints/transfer";
import { ApiError, formatApiError } from "@/api/client";
import { useAuth } from "@/auth/AuthContext";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ModalSection } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { downloadExport } from "@/lib/downloadExport";
import { IMPORT_ACCEPT } from "@/lib/importFile";
import { ERROR_TOAST_MS } from "@/lib/mutationErrors";

type ImportCounts = {
  sites: number;
  wifis: number;
  labels: number;
  clusters: number;
  networks: number;
  hosts: number;
  interfaces: number;
  vips: number;
  warnings: string[];
};

// An error that is not a mutation's (export, a file read); the import's is the
// cache's toast (#287).
const reportError = (err: unknown) => toast.danger(formatApiError(err), { timeout: ERROR_TOAST_MS });

/**
 * "Backup & restore" on a workspace's settings page: a tenant's, or Personal's
 * (`tenant` null). Every call targets THAT workspace, whatever the active one.
 * The caller gates on the role; the backend enforces it too (403).
 */
export function BackupSection({
  tenant,
  canImport,
}: {
  tenant: { id: string; name: string } | null;
  /** False: only the export, for a member who isn't an admin or a workspace
   *  that is read-only. */
  canImport: boolean;
}) {
  const { t } = useTranslation(["tenants", "common"]);
  const { refresh } = useAuth();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportCounts | null>(null);
  // Parsed-but-not-yet-confirmed import doc; presence opens the confirm.
  const [pendingImport, setPendingImport] = useState<unknown>(null);
  const scope = tenant?.id ?? null;
  const strong = <span className="text-foreground font-medium" />;

  const onExport = async () => {
    setImportResult(null);
    setIsExporting(true);
    try {
      await downloadExport(scope, tenant?.name);
    } catch (err) {
      reportError(err);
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
      reportError(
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
      return importAll(pendingImport, true, { tenant: scope });
    },
    onSuccess: (summary) => {
      setImportResult({ ...summary.imported, warnings: summary.warnings ?? [] });
      setPendingImport(null);
      // The whole tenant dataset changed → every cached list/detail is stale.
      queryClient.invalidateQueries();
      if (!tenant) void refresh(); // Personal is no longer empty (#294)
    },
    onError: () => setPendingImport(null),
  });

  return (
    <ModalSection icon={Database} title={t("backup.title")}>
      <p className="-mt-2 text-xs leading-relaxed text-default-500">
        <Trans
          t={t}
          i18nKey={!tenant ? "personal.backupIntro" : canImport ? "backup.intro" : "backup.introExport"}
          values={{ name: tenant?.name }}
          components={{
            name: strong,
            b: strong,
            danger: <span className="text-danger" />,
          }}
        />
      </p>

      {importResult && (
        <p className="text-[11px] text-success">{t("backup.imported", importResult)}</p>
      )}
      {importResult && importResult.warnings.length > 0 && (
        <ul
          aria-label={t("backup.warnings")}
          className="rounded-lg bg-warning/10 border border-warning/25 px-3 py-2 text-[11px] text-warning space-y-1"
        >
          {importResult.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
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
        title={tenant ? t("backup.confirmTitle", { name: tenant.name }) : t("personal.replaceTitle")}
        description={
          <Trans
            t={t}
            i18nKey={tenant ? "backup.confirmDescription" : "personal.replaceBody"}
            components={{ b: strong }}
          />
        }
        confirmLabel={t(tenant ? "backup.confirmLabel" : "personal.replaceConfirm")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Upload size={18} strokeWidth={2} />}
        isLoading={importMutation.isPending}
      />
    </ModalSection>
  );
}
