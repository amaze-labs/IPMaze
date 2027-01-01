import type { KeyboardEvent, ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { ExternalLink, Pencil } from "lucide-react";

import type { HostOverview } from "@/api/schemas";
import { currentNodeId, nodesHidden } from "@/lib/hostTree";
import { CopyableValue } from "@/components/common/CopyableValue";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { SyncedChip } from "@/components/appliances/parts";
import { Tooltip } from "@/components/ui/Tooltip";
import { Button, buttonClass } from "@/components/ui/Button";
import {
  ClusterRefChip,
  KindIcon,
  eligibleNodes,
  guestsOf,
  useHostHref,
  type HostsById,
} from "./parts/HostBits";
import { HostInterfacesTable, type SiteNameOf } from "./parts/HostInterfacesTable";
import { CurrentMark, HaChip } from "./detail/HostPlacementSection";
import { eyebrow } from "@/components/common/Section";
import { HiddenEnd } from "@/components/common/HiddenEnd";

export interface HostInlinePanelProps {
  row: HostOverview;
  hostsById: HostsById;
  siteName: SiteNameOf;
  onEdit: (row: HostOverview) => void;
  canWrite: boolean;
  /** The editor is waiting on its pickers: Edit spins. */
  editPending?: boolean;
}

/** Keys the tree/table under the panel navigate with: kept inside the panel
 *  so moving through its links does not also move the row selection. Every
 *  other key (`/`, Esc) still reaches the page. */
const NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", " ", "Home", "End"]);

/** A heading as the detail page's `Section` draws it: the eyebrow, then a
 *  plain count on the right. */
function Heading({ title, count }: { title: string; count?: number }) {
  return (
    <div className="mb-1.5 mt-4 flex items-center gap-2">
      <h3 className={eyebrow}>{title}</h3>
      {count !== undefined && <span className="ml-auto text-xs text-default-400">{count}</span>}
    </div>
  );
}

/** A guest's first address: its first IP, or "dhcp" when that is all it has. */
function firstAddress(h: HostOverview): string | null {
  const withIp = h.interfaces.find((i) => i.ip);
  if (withIp?.ip) return withIp.ip;
  return h.interfaces.some((i) => i.addressing === "dhcp") ? "dhcp" : null;
}

function HostRefChip({
  host,
  href,
  mark,
  withAddress = false,
}: {
  host: HostOverview;
  href: string;
  mark?: ReactNode;
  withAddress?: boolean;
}) {
  const addr = withAddress ? firstAddress(host) : null;
  return (
    <Link
      to={href}
      className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border border-foreground/[0.08] bg-content1 hover:border-foreground/20 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
    >
      <KindIcon kind={host.kind} size={12} />
      <span className="font-mono text-xs text-foreground">{host.hostname}</span>
      {addr && (
        <span className={`font-mono tabular-nums text-[11px] ${addr === "dhcp" ? "text-secondary" : "text-default-400"}`}>
          {addr}
        </span>
      )}
      {mark}
    </Link>
  );
}

function Placement({ row, hostsById }: { row: HostOverview; hostsById: HostsById }) {
  const { t } = useTranslation("hosts");
  const href = useHostHref();

  if (row.kind === "virtual") {
    const nodes = eligibleNodes(row, hostsById);
    const currentId = currentNodeId(row);
    const derived = row.derived_cluster && row.derived_cluster.id !== row.cluster?.id ? row.derived_cluster : null;
    return (
      <>
        <Heading title={t("detail.placement.title")} count={row.parent_host_ids.length} />
        {nodesHidden(row) && currentId === null ? (
          <HiddenEnd className="text-xs" />
        ) : row.parent_host_ids.length === 0 ? (
          <p className="text-xs text-default-400 italic">{t("inline.noPlacement")}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            {nodes.map((n) => (
              <HostRefChip
                key={n.id}
                host={n}
                href={href(n.id)}
                mark={n.id === currentId && row.parent_host_ids.length > 1 ? <CurrentMark /> : undefined}
              />
            ))}
            {row.parent_host_ids.length > 1 && (
              <HaChip n={row.parent_host_ids.length} unknown={currentId === null} />
            )}
            {derived && (
              <span className="inline-flex items-center gap-1.5 text-xs text-default-400">
                <Trans
                  t={t}
                  i18nKey="detail.placement.nodesOf"
                  count={row.parent_host_ids.length}
                  components={{ chip: <ClusterRefChip cluster={derived} derived /> }}
                />
              </span>
            )}
          </div>
        )}
      </>
    );
  }

  if (row.guest_ids.length === 0) return null;
  const { current, eligible } = guestsOf(row, hostsById);
  return (
    <>
      <Heading title={t("detail.placement.runsOnThisNode")} count={current.length} />
      {current.length ? (
        <div className="flex flex-wrap gap-1.5">
          {current.map((g) => (
            <HostRefChip key={g.id} host={g} href={href(g.id)} withAddress />
          ))}
        </div>
      ) : (
        <p className="text-xs text-default-400 italic">{t("detail.placement.noVm")}</p>
      )}
      {eligible.length > 0 && (
        <>
          <Heading title={t("detail.placement.canFailOver")} count={eligible.length} />
          <div className="flex flex-wrap gap-1.5">
            {eligible.map((g) => (
              <HostRefChip key={g.id} host={g} href={href(g.id)} withAddress />
            ))}
          </div>
        </>
      )}
    </>
  );
}

/**
 * The read surface a row click opens under the row (§3.5), in both the tree
 * and the flat table. Read-only: the only ways out are Open details and Edit
 * — wiring actions stay on the detail page.
 */
export function HostInlinePanel({ row, hostsById, siteName, onEdit, canWrite, editPending = false }: HostInlinePanelProps) {
  const { t } = useTranslation(["hosts", "common"]);
  const href = useHostHref();
  const site = row.site_id ? siteName(row.site_id) : undefined;
  const meta = [t(`bits.kindWord.${row.kind}`), row.cluster?.name, row.site_id ? site : t("tree.unplaced")].filter(Boolean).join(" · ");

  return (
    // Clicks and navigation keys stay inside: the row under which this is
    // rendered toggles the panel on click and moves the selection on arrows.
    <div
      className="bg-primary/[0.06] shadow-[inset_3px_0_0_var(--accent)] px-4 pt-3 pb-4 md:pl-10"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e: KeyboardEvent) => {
        if (NAV_KEYS.has(e.key)) e.stopPropagation();
      }}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {/* Copyable here: on phones the rows have no hover actions, and
            this header is where a tap lands (the networks are links in
            the interfaces below). */}
        <CopyableValue value={row.hostname} kind={t("detail.header.copyHostname")} className="font-mono text-[15px] font-medium text-foreground" />
        <span className="text-xs text-default-500">{meta}</span>
        {row.external_source && (
          <Tooltip
            content={t("detail.header.mirrored", { source: row.external_source })}
            contentClassName="max-w-xs text-xs"
          >
            <SyncedChip source={row.external_source} />
          </Tooltip>
        )}
        <span className="flex gap-1.5 w-full sm:w-auto sm:ml-auto">
          <Link to={href(row.id)} className={buttonClass({ variant: "outline", size: "sm" })}>
            <ExternalLink size={13} />
            {t("inline.openDetails")}
          </Link>
          <ReadOnlyTooltip show={!canWrite}>
            <Button
              variant="outline"
              size="sm"
              isDisabled={!canWrite}
              isLoading={editPending}
              onPress={() => onEdit(row)}
              startContent={<Pencil size={13} />}
            >
              {t("common:actions.edit")}
            </Button>
          </ReadOnlyTooltip>
        </span>
      </div>

      {row.description && <p className="mt-2 max-w-3xl text-sm text-default-500">{row.description}</p>}

      <Heading title={t("inline.interfaces")} count={row.interfaces.length} />
      <HostInterfacesTable row={row} siteName={siteName} />

      <Placement row={row} hostsById={hostsById} />
    </div>
  );
}
