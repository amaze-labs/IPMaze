import { useRef, useState } from "react";
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Database, Download, Upload } from "lucide-react";

import { exportAll, importAll } from "@/api/endpoints/transfer";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";

interface TenantBackupSectionProps {
  tenantId: string;
  tenantName: string;
  /** Surface backend errors (e.g. 403) in the page-level banner. */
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
        throw new Error("File is not a JSON object.");
      }
      const schema = (parsed as { $schema?: unknown }).$schema;
      if (schema !== "ipmaze-export-v1") {
        throw new Error(
          `Unsupported $schema (expected "ipmaze-export-v1", got "${String(
            schema,
          )}").`,
        );
      }
      setPendingImport(parsed);
    } catch (err) {
      onError(
        err instanceof Error
          ? new ApiError(0, err.message)
          : new ApiError(0, "Could not read the file."),
      );
    }
  };

  const importMutation = useMutation({
    mutationFn: async () => {
      if (!pendingImport) throw new Error("No import staged.");
      return importAll(pendingImport, true, { tenant: tenantId });
    },
    onSuccess: (summary) => {
      setImportResult(summary.imported);
      setPendingImport(null);
      // The whole tenant dataset changed → every cached list/detail is stale.
      queryClient.invalidateQueries();
    },
    onError: (err) => {
      setPendingImport(null);
      onError(err);
    },
  });

  return (
    <section className="rounded-2xl bg-content1/40 border border-foreground/[0.06] p-5 sm:p-6 mb-6">
      <div className="flex items-center gap-2 mb-1">
        <Database size={16} className="text-primary" />
        <h2 className="text-sm font-semibold tracking-tight">
          Backup &amp; restore
        </h2>
      </div>
      <p className="text-xs leading-relaxed text-default-500 mb-4 pl-0.5">
        Export a JSON snapshot of every site, network, Wi-Fi, host, interface
        and label in{" "}
        <span className="text-foreground font-medium">{tenantName}</span>.
        Importing{" "}
        <span className="text-danger">replaces everything</span> in this tenant
        — the file holds no real IDs, so it's safe to share or move between
        workspaces.
      </p>

      {importResult && (
        <p className="text-[11px] text-success mb-3 pl-0.5">
          Imported {importResult.sites} sites, {importResult.wifis} Wi-Fi,{" "}
          {importResult.labels} labels, {importResult.clusters} clusters,{" "}
          {importResult.networks} networks, {importResult.hosts} hosts,{" "}
          {importResult.interfaces} interfaces, {importResult.vips} VIPs.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          color="primary"
          variant="flat"
          size="sm"
          startContent={<Download size={14} />}
          className="!rounded-2xl font-medium"
          isLoading={isExporting}
          onPress={onExport}
        >
          Export to JSON
        </Button>
        <Button
          type="button"
          variant="bordered"
          size="sm"
          startContent={<Upload size={14} />}
          className="!rounded-2xl font-medium"
          isDisabled={importMutation.isPending}
          onPress={() => fileInputRef.current?.click()}
        >
          Import from JSON…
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
        title={`Replace all data in "${tenantName}"?`}
        description={
          <>
            This permanently deletes{" "}
            <span className="text-foreground font-medium">
              every site, network, host and other resource
            </span>{" "}
            currently in this tenant and replaces it with the file's contents.
            This cannot be undone.
          </>
        }
        confirmLabel="Replace data"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Upload size={18} strokeWidth={2} />}
        isLoading={importMutation.isPending}
      />
    </section>
  );
}
