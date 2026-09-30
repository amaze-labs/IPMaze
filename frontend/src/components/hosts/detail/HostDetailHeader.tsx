import { Link } from "react-router-dom";
import { ArrowLeft, Check, Copy, MapPin, Pencil, RefreshCw, Trash2 } from "lucide-react";

import type { HostOverview } from "@/api/schemas";
import { useCopyOnClick } from "@/components/common/CopyableValue";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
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
            <button
              type="button"
              onClick={copy}
              title={copied ? "Copied to clipboard" : "Copy hostname"}
              aria-label={`Copy hostname ${row.hostname}`}
              className="inline-flex items-center justify-center w-7 h-7 rounded-lg text-default-400 hover:text-foreground hover:bg-content3 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
            >
              {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
            </button>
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
            {row.site_id && siteName ? (
              <Link
                to={`/sites/${row.site_id}`}
                className="inline-flex items-center gap-1 text-xs text-primary-300 hover:underline underline-offset-2"
              >
                <MapPin size={12} className="text-default-400" />
                {siteName}
              </Link>
            ) : (
              <span
                className="inline-flex items-center gap-1 text-xs italic text-default-400"
                title="No interface on a site network, or interfaces on several sites"
              >
                <MapPin size={12} />
                Unplaced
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
    </header>
  );
}
