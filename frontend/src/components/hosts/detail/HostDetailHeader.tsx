import { Link } from "react-router-dom";
import { Check, Copy, Pencil, Printer, Trash2, X } from "lucide-react";

import type { HostOverview } from "@/api/schemas";
import { SyncedChip } from "@/components/appliances/parts";
import { BackLink } from "@/components/common/BackLink";
import { Chip } from "@/components/common/Chip";
import { useCopyOnClick } from "@/components/common/CopyableValue";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { detailTitle } from "@/components/common/Section";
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
  /** Physical hosts only (#242): a VM has nothing to stick a label on. */
  onPrintLabel?: () => void;
  isEditLoading?: boolean;
  /** Why the editor could not open (its host, labels or clusters failed). */
  editError?: string | null;
  onDismissEditError?: () => void;
  isDeleting?: boolean;
}

const chipLink =
  "inline-flex rounded-full hover:opacity-80 transition-opacity focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50";

/**
 * The appliance page's header: `← Hosts · Site`, the kind icon and the
 * hostname (copyable), then what the host is — kind, the cluster it is a
 * member of, the integration that mirrors it, labels, description. Where it
 * runs is the answer box's, said once (#133: never as a cluster chip here).
 */
export function HostDetailHeader({
  row,
  siteName,
  backHref,
  canWrite,
  onEdit,
  onDelete,
  onPrintLabel,
  isEditLoading,
  editError,
  onDismissEditError,
  isDeleting,
}: HostDetailHeaderProps) {
  const { copied, copy } = useCopyOnClick(row.hostname);

  return (
    <>
      <BackLink to={backHref} label="Hosts" context={siteName} className="mb-4" />

      <header className="mb-[18px] flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className={`flex items-center gap-3 ${detailTitle}`}>
            <KindIcon kind={row.kind} size={26} />
            <span className="min-w-0 break-all">{row.hostname}</span>
            {/* `onClick`, not `onPress`: the copy hook takes the DOM event to stop
                it (same as the network pane's Copy CIDR). */}
            <Tooltip content={copied ? "Copied" : "Copy hostname"} contentClassName="text-xs">
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                onClick={copy}
                aria-label={copied ? "Hostname copied to clipboard" : `Copy hostname ${row.hostname}`}
                className="h-6 w-6 min-w-6 shrink-0 rounded-md text-default-400 hover:text-foreground"
              >
                {copied ? <Check size={13} className="text-success" /> : <Copy size={13} />}
              </Button>
            </Tooltip>
          </h1>

          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[13.5px] text-default-600">
            <Chip mono uppercase>
              {row.kind === "virtual" ? "Virtual" : "Physical"}
            </Chip>
            {row.cluster && (
              <Link to={`/clusters/${row.cluster.id}`} className={chipLink} title={`Member of ${row.cluster.name}`}>
                <ClusterRefChip cluster={row.cluster} />
              </Link>
            )}
            {row.external_source && (
              <Tooltip
                content={
                  <>
                    Mirrored by {row.external_source}
                    {row.external_id && (
                      <>
                        {" "}
                        (<span className="font-mono">{row.external_id}</span>)
                      </>
                    )}
                    : manual edits are overwritten on its next sync.
                  </>
                }
                contentClassName="max-w-xs text-xs"
              >
                <SyncedChip source={row.external_source} />
              </Tooltip>
            )}
            <LabelChips labels={row.labels} />
            {row.description && <span className="text-default-400">· {row.description}</span>}
          </div>
        </div>

        <div className="flex gap-2 max-sm:w-full">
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
          {onPrintLabel && (
            <Button variant="outline" size="sm" onPress={onPrintLabel} startContent={<Printer size={13} />}>
              Print label
            </Button>
          )}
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
      </header>

      {editError && (
        <div
          role="alert"
          className="mb-[18px] flex items-start gap-2 rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger"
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
    </>
  );
}
