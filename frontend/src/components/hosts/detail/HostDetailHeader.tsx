import { Link } from "react-router-dom";
import { ArrowLeft, Check, Copy, MapPin, Pencil, RefreshCw, Trash2, X } from "lucide-react";

import type { HostOverview } from "@/api/schemas";
import { useCopyOnClick } from "@/components/common/CopyableValue";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { ClusterRefChip, KindIcon, LabelChips } from "@/components/hosts/parts/HostBits";

export interface HostDetailHeaderProps {
  row: HostOverview;
  siteName?: string;
  /** `/hosts`, keeping the `?site=` scope. */
  backHref: string;
  canWrite: boolean;
  onEdit: () => void;
  onDelete: () => void;
  isEditLoading?: boolean;
  /** Why the editor could not open (its host, labels or clusters failed). */
  editError?: string | null;
  onDismissEditError?: () => void;
  isDeleting?: boolean;
}

const chipLink =
  "inline-flex rounded-full hover:opacity-80 transition-opacity focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50";

/**
 * §3.6 item 1: a flat header that says what the host is before anything else
 * — hostname (copyable), kind, cluster, site, labels, description — with no
 * eyebrow and no gradient.
 */
export function HostDetailHeader({
  row,
  siteName,
  backHref,
  canWrite,
  onEdit,
  onDelete,
  isEditLoading,
  editError,
  onDismissEditError,
  isDeleting,
}: HostDetailHeaderProps) {
  const { copied, copy } = useCopyOnClick(row.hostname);
  // A VM's hypervisor cluster, when it is not also the cluster it is a member
  // of: dashed, so "runs on" never reads like "is a member of" (#133).
  const derived =
    row.kind === "virtual" && row.derived_cluster && row.derived_cluster.id !== row.cluster?.id
      ? row.derived_cluster
      : null;

  return (
    <header className="pb-5">
      <Link
        to={backHref}
        className="inline-flex items-center gap-1.5 text-[12.5px] text-default-400 hover:text-foreground transition-colors w-fit mb-3"
      >
        <ArrowLeft size={13} />
        Hosts
      </Link>

      <div className="flex flex-col sm:flex-row sm:items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="flex flex-wrap items-center gap-x-2 gap-y-1.5 mb-2">
            <span className="font-mono text-2xl font-medium tracking-tight break-all">{row.hostname}</span>
            {/* `onClick`, not `onPress`: the copy hook takes the DOM event to stop
                it (same as the network pane's Copy CIDR). */}
            <Tooltip content={copied ? "Copied" : "Copy hostname"} contentClassName="text-xs">
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                onClick={copy}
                aria-label={copied ? "Hostname copied to clipboard" : `Copy hostname ${row.hostname}`}
                className="h-7 w-7 min-w-7 rounded-lg text-default-400 hover:text-foreground"
              >
                {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
              </Button>
            </Tooltip>
          </h1>

          <div className="flex flex-wrap items-center gap-1.5 mb-2">
            <span className="inline-flex items-center gap-1 h-5 px-2 rounded-full border border-foreground/[0.10] text-[11px] text-default-500">
              <KindIcon kind={row.kind} size={11} />
              {row.kind === "virtual" ? "Virtual" : "Physical"}
            </span>
            {row.cluster && (
              <Link to={`/clusters/${row.cluster.id}`} className={chipLink} title={`Cluster ${row.cluster.name}`}>
                <ClusterRefChip cluster={row.cluster} />
              </Link>
            )}
            {derived && (
              <Link to={`/clusters/${derived.id}`} className={chipLink}>
                <ClusterRefChip cluster={derived} derived />
              </Link>
            )}
            {row.site_id === null ? (
              <span
                className="inline-flex items-center gap-1 text-xs italic text-default-400"
                title="No interface on a site network, or interfaces on several sites"
              >
                <MapPin size={12} />
                Unplaced
              </span>
            ) : siteName ? (
              <Link
                to={`/sites/${row.site_id}`}
                className="inline-flex items-center gap-1 text-xs text-primary-300 hover:underline underline-offset-2"
              >
                <MapPin size={12} className="text-default-400" />
                {siteName}
              </Link>
            ) : (
              // Placed, but the sites list is still loading (or failed): a
              // neutral dash, never a false "Unplaced".
              <span className="inline-flex items-center gap-1 text-xs text-default-400">
                <MapPin size={12} aria-hidden="true" />
                <span aria-hidden="true">—</span>
                <span className="sr-only">Site unknown</span>
              </span>
            )}
            {row.labels.length > 0 && <span className="text-default-400/60 text-xs">·</span>}
            <LabelChips labels={row.labels} />
          </div>

          {row.description ? (
            <p className="text-sm text-default-500 max-w-3xl">{row.description}</p>
          ) : (
            <p className="text-sm italic text-default-400">No description</p>
          )}

          {row.external_source && (
            <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-secondary/40 bg-secondary/10 px-2.5 py-1 text-[11.5px] text-foreground">
              <RefreshCw size={12} className="text-secondary shrink-0" aria-hidden />
              Mirrored by {row.external_source} — manual edits are overwritten on its next sync
            </div>
          )}
        </div>

        <div className="flex gap-2 shrink-0">
          <ReadOnlyTooltip show={!canWrite}>
            <Button
              variant="outline"
              size="sm"
              isDisabled={!canWrite}
              isLoading={isEditLoading}
              onPress={onEdit}
              startContent={<Pencil size={13} />}
            >
              Edit
            </Button>
          </ReadOnlyTooltip>
          <ReadOnlyTooltip show={!canWrite}>
            <Button
              variant="danger-soft"
              size="sm"
              isDisabled={!canWrite}
              isLoading={isDeleting}
              onPress={onDelete}
              startContent={<Trash2 size={13} />}
            >
              Delete
            </Button>
          </ReadOnlyTooltip>
        </div>
      </div>

      {editError && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          <span className="flex-1 break-words">{editError}</span>
          {onDismissEditError && (
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              onPress={onDismissEditError}
              aria-label="Dismiss"
              className="h-5 w-5 min-w-5 shrink-0 rounded-md text-danger/80 hover:text-danger"
            >
              <X size={13} />
            </Button>
          )}
        </div>
      )}
    </header>
  );
}
