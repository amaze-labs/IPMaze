import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Pencil, Printer, Trash2, X } from "lucide-react";

import type { HostOverview } from "@/api/schemas";
import { SyncedChip } from "@/components/appliances/parts";
import { BackLink } from "@/components/common/BackLink";
import { Chip } from "@/components/common/Chip";
import { CopyableValue } from "@/components/common/CopyableValue";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { detailTitle } from "@/components/common/Section";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { SshConnect } from "@/components/hosts/detail/SshConnect";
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
  const { t } = useTranslation(["hosts", "common"]);
  return (
    <>
      <BackLink to={backHref} label={t("common:entities.hosts")} context={siteName} className="mb-4" />

      <header className="mb-[18px] flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className={`flex items-center gap-3 ${detailTitle}`}>
            <KindIcon kind={row.kind} size={26} />
            {/* The title copies itself, glyph after it (#205). */}
            <CopyableValue value={row.hostname} kind={t("detail.header.copyHostname")} glyphSize={15} wrap className="hover:text-foreground" />
          </h1>

          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[13.5px] text-default-600">
            <Chip mono uppercase>
              {row.kind === "virtual" ? t("bits.kind.virtual") : t("bits.kind.physical")}
            </Chip>
            {row.cluster && (
              <Link to={`/clusters/${row.cluster.id}`} className={chipLink} title={t("detail.header.memberOf", { cluster: row.cluster.name })}>
                <ClusterRefChip cluster={row.cluster} />
              </Link>
            )}
            {row.external_source && (
              <Tooltip
                content={
                  row.external_id ? (
                    <Trans
                      t={t}
                      i18nKey="detail.header.mirroredId"
                      values={{ source: row.external_source, id: row.external_id }}
                      components={{ mono: <span className="font-mono" /> }}
                    />
                  ) : (
                    t("detail.header.mirrored", { source: row.external_source })
                  )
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

        <div className="flex flex-wrap gap-2 max-sm:w-full">
          <SshConnect ssh={row.ssh} />
          <ReadOnlyTooltip show={!canWrite}>
            <Button
              variant="outline"
              size="sm"
              isDisabled={!canWrite}
              isLoading={isEditLoading}
              onPress={onEdit}
              startContent={<Pencil size={13} />}
            >
              {t("common:actions.edit")}
            </Button>
          </ReadOnlyTooltip>
          {onPrintLabel && (
            <Button variant="outline" size="sm" onPress={onPrintLabel} startContent={<Printer size={13} />}>
              {t("detail.header.printLabel")}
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
              {t("common:actions.delete")}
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
              aria-label={t("detail.header.dismiss")}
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
